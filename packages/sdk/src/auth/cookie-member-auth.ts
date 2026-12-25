import { AbortScope } from "../internal/abort-scope.ts";
import { abortableResponse } from "../internal/body.ts";
import {
	type CookieMemberAuthView,
	CookieMemberAuthViewSchema,
	errorFromResponse,
	KitError,
	type LoginSource,
	type MemberAuthView,
	type MemberLoginRequest,
	type MemberOidcOnboardingRequest,
	type MemberOidcProfile,
	MemberOidcProfileSchema,
	type MemberPasswordUpdateRequest,
} from "../protocol/index.ts";
import type { ChatProvider } from "../providers/contract.ts";
import { createKitClient, type KitClient } from "../providers/kit/client.ts";
import { createRequest, type RequestClient } from "../request/index.ts";
import { bindChatProvider } from "./bound-chat-provider.ts";
import type { ConfidentialOidcBrowser, ConfidentialOidcPending, ConfidentialOidcReturn } from "./confidential-oidc.ts";
import type {
	MemberAuthController,
	MemberAuthSnapshot,
	MemberOidcSession,
	StoredMemberSession,
} from "./member-auth.ts";
import { authSignal, onboardingProfile, passwordError, publicPending } from "./onboarding.ts";

/** 由浏览器宿主提供前台交互和跨标签通知。SDK core 不创建 DOM 监听或访问存储。 */
export interface CookieMemberAuthOptions {
	baseUrl: string;
	mode: "member" | "anonymous" | "oidc";
	passwordLogin: boolean;
	registration?: boolean;
	sources?: {
		items: LoginSource[];
		current: string;
		automatic?: string;
		create(source: LoginSource): Pick<CookieMemberAuthOptions, "oidc" | "confidentialOidc">;
	};
	linkSessionId?: string;
	/** 默认恢复已有 Cookie。宿主有未确认的登录事务时，仅接受显式登录或授权回调。 */
	restoreExistingCookie?: boolean;
	oidc?: MemberOidcSession;
	confidentialOidc?: ConfidentialOidcBrowser;
	fetchImpl?: typeof fetch;
	createClient?: (request: RequestClient) => KitClient;
	createChatProvider?: (request: RequestClient) => ChatProvider;
	events?: {
		subscribe(handlers: { activity(): void; synchronize(): void }): () => void;
		announce(): void;
		serialize?(action: () => Promise<void>): Promise<void>;
	};
}

function reason(error: unknown) {
	if (!(error instanceof KitError)) return undefined;
	const details = error.details;
	return details && typeof details === "object" && "reason" in details ? details.reason : undefined;
}

function unauthenticated(error: unknown): error is KitError {
	return error instanceof KitError && error.status === 401;
}

function uncertain(error: unknown) {
	return !(error instanceof KitError) || error.status >= 500;
}

function invalidEnterpriseProof(error: unknown) {
	return (
		error instanceof KitError &&
		error.messageKey !== "serverErrors.invalidCredentials" &&
		[401, 403].includes(error.status)
	);
}

function sessionView(value: MemberAuthView) {
	const result = CookieMemberAuthViewSchema.safeParse(value);
	if (!result.success || !result.data.session_id || !(Date.parse(result.data.expires_at) > Date.now())) {
		throw new KitError("unauthorized", "无法恢复有效的 Kit 会话", { status: 401 });
	}
	return result.data;
}

function required<T>(operation: T | undefined): T {
	if (!operation) throw new KitError("not_found", "当前后端未配置 Kit Cookie 会话接口");
	return operation;
}

/** 每个业务客户端固定一个公开会话 ID。Cookie 由浏览器管理，旧客户端无法借用新身份。 */
export function createCookieMemberAuthController(options: CookieMemberAuthOptions): MemberAuthController & {
	adoptOnboarding(pending: {
		sourceId?: string;
		previousSessionId?: string;
		state: string;
		expires_at: string;
		profile?: MemberOidcProfile;
	}): Promise<void>;
	updatePassword(input: MemberPasswordUpdateRequest): Promise<void>;
	restoreCookieSession(sessionId: string, confirm: (view: CookieMemberAuthView) => Promise<boolean>): Promise<void>;
} {
	let sourceId = options.sources?.current;
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const listeners = new Set<() => void>();
	let snapshot: MemberAuthSnapshot = {
		status: "checking",
		pending: false,
		generation: 0,
		member: null,
		client: null,
		chatProvider: null,
		error: null,
		errorDetail: null,
	};
	const lifetime = new AbortController();
	let owner: AbortController | undefined;
	let session: CookieMemberAuthView | undefined;
	let candidate: StoredMemberSession | null = null;
	let confidentialPending: ConfidentialOidcPending | undefined;
	let logoutId: string | undefined;
	let expiry: ReturnType<typeof setTimeout> | undefined;
	let unsubscribe: (() => void) | undefined;
	let started: Promise<void> | undefined;
	let busy = false;
	let revision = 0;
	let lastActivity = -Infinity;
	let activityPending = false;
	let syncAgain = false;
	let linkSessionId = options.linkSessionId;
	let linkMemberId: string | undefined;
	let beforeExchangeId: string | undefined;
	let requireLogin = options.restoreExistingCookie === false || linkSessionId !== undefined;
	let memberEndpoint: "unknown" | "available" | "missing" = "unknown";

	function publish(patch: Partial<MemberAuthSnapshot>) {
		if (lifetime.signal.aborted) return;
		snapshot = { ...snapshot, ...patch };
		if (snapshot.status !== "onboarding") delete snapshot.onboarding;
		for (const listener of listeners) listener();
	}
	function discardIdentity() {
		owner?.abort();
		owner = undefined;
		session = undefined;
		clearTimeout(expiry);
		lastActivity = -Infinity;
		activityPending = false;
	}
	function detach(status: MemberAuthSnapshot["status"], onboarding?: MemberAuthSnapshot["onboarding"]) {
		discardIdentity();
		publish({
			status,
			onboarding,
			member: null,
			client: null,
			chatProvider: null,
			generation: snapshot.generation + 1,
		});
	}
	function report(error: unknown) {
		publish({
			error: error instanceof Error ? error.message : "登录失败，请重试",
			errorDetail: error instanceof KitError ? error : null,
		});
	}
	function connection(sessionId?: string, bearer?: string, identity?: AbortController) {
		// 只有匿名业务客户端没有会话 ID；它使用独立的访客 Cookie。初次 /me 仍明确探测成员会话。
		const credentialHeaders: Record<string, string> = identity && !sessionId ? {} : { "X-Kit-Session": "cookie" };
		if (sessionId) credentialHeaders["X-Kit-Session-Id"] = sessionId;
		if (bearer) credentialHeaders.Authorization = `Bearer ${bearer}`;
		return {
			baseUrl: options.baseUrl,
			headers: () => credentialHeaders,
			fetchImpl: async (url: RequestInfo | URL, init?: RequestInit) => {
				const parent = identity?.signal ?? lifetime.signal;
				const signal = init?.signal ? AbortSignal.any([parent, init.signal]) : parent;
				const scope = new AbortScope(signal);
				try {
					scope.check();
					if (sourceId && String(url).includes("/auth/oidc/")) {
						const headers = new Headers(init?.headers);
						headers.set("X-Kit-Auth-Source", sourceId);
						init = { ...init, headers };
					}
					const response = await scope.wait(fetchImpl(url, { ...init, credentials: "include", signal }), (late) =>
						late.body?.cancel(),
					);
					if (response.status === 401 && identity && identity === owner) {
						detach("signed-out");
						void synchronize();
					}
					return abortableResponse(response, signal);
				} finally {
					scope.release();
				}
			},
		};
	}
	function makeClient(config: ReturnType<typeof connection>) {
		return options.createClient
			? options.createClient(createRequest({ ...config, mapHttpError: errorFromResponse }))
			: createKitClient(config);
	}
	const publicAuth = makeClient(connection()).auth;
	function guardStream(identity: AbortController, stream: ChatProvider["stream"]): ChatProvider["stream"] {
		return async (id, input) => {
			identity.signal.throwIfAborted();
			const signal = input?.signal ? AbortSignal.any([identity.signal, input.signal]) : identity.signal;
			try {
				await stream(id, { ...input, signal });
			} catch (error) {
				if (identity === owner && unauthenticated(error)) {
					detach("signed-out");
					void synchronize();
				}
				throw error;
			}
		};
	}
	function install(view: CookieMemberAuthView | undefined) {
		if (lifetime.signal.aborted) return;
		const same =
			owner && session?.session_id === view?.session_id && session?.member.member_id === view?.member.member_id;
		if (!same) {
			discardIdentity();
			owner = new AbortController();
			const config = connection(view?.session_id, undefined, owner);
			const client = makeClient(config);
			const provider = options.createChatProvider?.(createRequest({ ...config, mapHttpError: errorFromResponse }));
			publish({
				status: view ? "signed-in" : "anonymous",
				member: view?.member ?? null,
				loginMethod: view?.login_method,
				client: { ...client, stream: guardStream(owner, client.stream.bind(client)) },
				chatProvider: provider ? bindChatProvider(provider, guardStream(owner, provider.stream.bind(provider))) : null,
				generation: snapshot.generation + 1,
				error: null,
				errorDetail: null,
			});
		}
		session = view;
		clearTimeout(expiry);
		if (view)
			expiry = setTimeout(
				() => {
					detach("checking");
					void synchronize();
				},
				Math.min(Math.max(0, Date.parse(view.expires_at) - Date.now()), 2_147_483_647),
			);
	}
	function signedOut() {
		if (linkSessionId !== undefined) return;
		if (options.mode === "anonymous") install(undefined);
		else detach("signed-out");
	}
	function syncFailure(error: unknown) {
		if (candidate || (confidentialPending && (!beforeExchangeId || !unauthenticated(error)))) return;
		if (unauthenticated(error)) {
			memberEndpoint = "available";
			if (confidentialPending) forgetOidc();
			signedOut();
			return;
		}
		if (
			options.mode === "anonymous" &&
			memberEndpoint === "unknown" &&
			error instanceof KitError &&
			[404, 405, 501].includes(error.status)
		) {
			// 纯访客自建后端无需提供成员端点；仅首次探测可确认该能力缺失。
			memberEndpoint = "missing";
			signedOut();
			return;
		}
		if (!owner) {
			detach("error");
			report(error);
		}
	}
	function syncView(view: MemberAuthView) {
		memberEndpoint = "available";
		if (candidate || confidentialPending) {
			if (view.session_id === beforeExchangeId) return;
			forgetOidc();
		}
		if (options.mode === "anonymous" && !view.member) install(undefined);
		else install(sessionView(view));
	}
	async function synchronize() {
		if (lifetime.signal.aborted || logoutId || requireLogin) return;
		if (memberEndpoint === "missing") return signedOut();
		if (busy) {
			syncAgain = true;
			return;
		}
		const turn = ++revision;
		try {
			const view = await publicAuth.me(authSignal(lifetime.signal));
			if (turn === revision) syncView(view);
		} catch (error) {
			if (turn === revision) syncFailure(error);
		}
	}
	async function act(action: () => Promise<void>, pending = true) {
		if (busy || lifetime.signal.aborted) return;
		++revision;
		busy = true;
		publish({ pending, error: null, errorDetail: null });
		try {
			const guarded = () => {
				lifetime.signal.throwIfAborted();
				return action();
			};
			if (options.events?.serialize) await options.events.serialize(guarded);
			else await guarded();
		} catch (error) {
			if (!lifetime.signal.aborted) report(error);
			throw error;
		} finally {
			busy = false;
			publish({ pending: false });
			if (syncAgain) {
				syncAgain = false;
				void synchronize();
			}
		}
	}
	function forgetOidc() {
		candidate = null;
		confidentialPending = undefined;
		options.oidc?.clear();
		options.confidentialOidc?.clear();
	}
	async function readSessionId() {
		try {
			const current = await publicAuth.me(authSignal(lifetime.signal));
			if (linkSessionId !== undefined) linkMemberId = current.member?.member_id;
			return current.session_id;
		} catch (error) {
			if (!unauthenticated(error)) throw error;
			return undefined;
		}
	}
	async function accept(issued: CookieMemberAuthView) {
		// 验证浏览器实际保存了本次签发的 Cookie；第三方 Cookie 被拦或并行换号均不能借用另一会话。
		const expected = sessionView(issued);
		if (
			linkSessionId !== undefined &&
			(expected.member.member_id !== linkMemberId ||
				expected.session_id === linkSessionId ||
				!expected.member.oidc_bound)
		) {
			requireLogin = true;
			throw new KitError("unauthorized", "企业关联后的会话不匹配");
		}
		let view: CookieMemberAuthView;
		try {
			view = sessionView(await makeClient(connection(expected.session_id)).auth.me(authSignal(lifetime.signal)));
			if (view.session_id !== expected.session_id || view.member.member_id !== expected.member.member_id)
				throw new KitError("unauthorized", "Kit 会话已更换");
		} catch (error) {
			if (!unauthenticated(error)) throw error;
			requireLogin = true;
			throw new KitError("unauthorized", "浏览器未保存本次登录 Cookie，或会话已切换。请使用同站点地址重新登录。", {
				messageKey: "serverErrors.cookieSessionUnconfirmed",
			});
		}
		forgetOidc();
		linkSessionId = undefined;
		requireLogin = false;
		memberEndpoint = "available";
		install(view);
		options.events?.announce();
	}
	async function recoverIssue(error: unknown, matches: (view: CookieMemberAuthView) => boolean) {
		// 写入可能已完成：仅查询当前 Cookie，绝不自动重放登录或兑换。
		try {
			const view = sessionView(await publicAuth.me(authSignal(lifetime.signal)));
			if (matches(view)) {
				await accept(view);
				return;
			}
		} catch {
			/* 保留原始签发错误供显式重试。 */
		}
		throw error;
	}
	function showOnboarding(expiresAt: string, profile = confidentialPending?.profile) {
		if (linkSessionId !== undefined || !(Date.parse(expiresAt) > Date.now()))
			throw new KitError("unauthorized", "无法继续首次登录，请重新进行企业登录");
		detach("onboarding", {
			state: confidentialPending?.state,
			previousSessionId: confidentialPending?.previousSessionId,
			expires_at: expiresAt,
			profile: MemberOidcProfileSchema.safeParse(profile).data,
		});
		expiry = setTimeout(
			() => {
				forgetOidc();
				signedOut();
			},
			Math.max(0, Date.parse(expiresAt) - Date.now()),
		);
	}
	async function confirmConfidentialIssue(issue: () => Promise<CookieMemberAuthView>) {
		let issued: CookieMemberAuthView | undefined;
		try {
			issued = await issue();
			await accept(issued);
		} catch (error) {
			if (issued || uncertain(error) || invalidEnterpriseProof(error)) {
				forgetOidc();
				requireLogin = true;
				signedOut();
			}
			// 没收到签发回执时无法识别其身份，不用别的标签页当前 Cookie 推断结果。
			if (issued && uncertain(error)) {
				const expected = issued.session_id;
				return recoverIssue(error, (view) => view.session_id === expected);
			}
			throw error;
		}
	}
	async function restoreConfidential(flow: ConfidentialOidcReturn, browser: ConfidentialOidcBrowser) {
		beforeExchangeId = flow.previousSessionId;
		if (flow.kind === "cancel") {
			await required(publicAuth.cancelOidc)({ state: flow.state }, authSignal(lifetime.signal));
			throw new KitError("unauthorized", "企业登录已取消，请重新登录");
		}
		if ((await readSessionId()) !== beforeExchangeId)
			throw new KitError("unauthorized", "浏览器中的账号已切换，请重新开始企业登录");
		if (flow.kind === "onboarding") {
			if (!(Date.parse(flow.expires_at) > Date.now()))
				throw new KitError("unauthorized", "首次登录已过期，请重新进行企业登录");
			confidentialPending = flow;
			showOnboarding(flow.expires_at);
			return;
		}
		const response = await required(publicAuth.completeOidc)(
			{ redirect_uri: browser.redirectUri, state: flow.state, code: flow.code, ...linkBody() },
			authSignal(lifetime.signal),
		);
		if (response.status === "authenticated") {
			await confirmConfidentialIssue(async () => response.session);
			return;
		}
		const pending: ConfidentialOidcPending = {
			kind: "onboarding",
			state: flow.state,
			expires_at: response.expires_at,
			profile: MemberOidcProfileSchema.safeParse(response.profile).data,
			previousSessionId: beforeExchangeId,
		};
		browser.savePending(pending);
		confidentialPending = pending;
		showOnboarding(pending.expires_at);
	}
	function beginPublicOnboarding(error: KitError, expiresAt: string) {
		confidentialPending = publicPending(error, beforeExchangeId);
		if (!confidentialPending) return showOnboarding(expiresAt, onboardingProfile(error));
		candidate = null;
		options.oidc?.clear();
		showOnboarding(confidentialPending.expires_at);
	}
	function linkBody() {
		if (linkSessionId === undefined) return {};
		if (!linkMemberId || !linkSessionId || linkSessionId !== beforeExchangeId)
			throw new KitError("unauthorized", "浏览器中的账号已切换，请重新开始关联");
		return { link_session_id: linkSessionId };
	}
	async function exchange(expectedMember?: string, allowRefresh = true): Promise<void> {
		if (!candidate) throw new KitError("unauthorized", "请重新进行企业登录");
		const token = candidate.access_token;
		let issued: CookieMemberAuthView | undefined;
		try {
			issued = await required(publicAuth.exchangeOidcWithCookie)(
				token,
				authSignal(lifetime.signal),
				linkBody().link_session_id,
			);
			await accept(issued);
		} catch (error) {
			if (
				linkSessionId === undefined &&
				allowRefresh &&
				reason(error) === "oidc_token_predates_binding" &&
				options.oidc
			) {
				// Keycloak 的 iat 精确到秒。同秒登录只对服务端明确拒绝的凭据重新取证。
				await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
				lifetime.signal.throwIfAborted();
				candidate = await options.oidc.refresh();
				return exchange(expectedMember, false);
			}
			if (error instanceof KitError && error.status === 403 && reason(error) === "oidc_onboarding_required") {
				beginPublicOnboarding(error, candidate.expires_at);
				return;
			}
			forgetOidc();
			signedOut();
			if (uncertain(error)) {
				requireLogin = true;
				return recoverIssue(error, (view) =>
					issued
						? view.session_id === issued.session_id
						: view.session_id !== beforeExchangeId && view.member.member_id === expectedMember,
				);
			}
			throw error;
		}
	}
	async function resumeConfidential(browser: ConfidentialOidcBrowser) {
		try {
			const flow = browser.restore();
			if (!flow) return false;
			await act(() => restoreConfidential(flow, browser), false);
			return true;
		} catch (error) {
			requireLogin = true;
			throw error;
		}
	}
	function restoreWithoutCallback() {
		if (linkSessionId === undefined) return requireLogin ? signedOut() : synchronize();
		if (options.restoreExistingCookie === false) return detach("signed-out");
		throw new KitError("unauthorized", "企业关联已取消，请重新开始关联");
	}
	async function restoreLogin() {
		if (options.confidentialOidc && (await resumeConfidential(options.confidentialOidc))) return;
		candidate = (await options.oidc?.restore()) ?? null;
		if (lifetime.signal.aborted) return;
		if (!candidate) return restoreWithoutCallback();
		await act(async () => {
			beforeExchangeId = await readSessionId();
			await exchange();
		}, false);
	}
	async function recoverLink() {
		const original = linkSessionId;
		linkSessionId = undefined;
		if (!original || options.restoreExistingCookie === false) return signedOut();
		try {
			const view = sessionView(await makeClient(connection(original)).auth.me(authSignal(lifetime.signal)));
			if (view.session_id !== original || (linkMemberId && view.member.member_id !== linkMemberId)) return signedOut();
			install(view);
			requireLogin = false;
		} catch {
			// 无法确认原 Cookie 时保留关联错误，不接管其他会话。
			signedOut();
		}
	}
	async function start() {
		let ready = false;
		let synchronizeAfterStart = false;
		unsubscribe = options.events?.subscribe({
			activity: () => void activity(),
			synchronize: () => {
				if (ready) void synchronize();
				else synchronizeAfterStart = true;
			},
		});
		try {
			await restoreLogin();
			if (snapshot.status === "signed-out" && !snapshot.error && options.sources?.automatic && !lifetime.signal.aborted)
				await beginLogin(options.sources.automatic);
		} catch (error) {
			if (!lifetime.signal.aborted) {
				forgetOidc();
				await recoverLink();
				report(error);
			}
		} finally {
			ready = true;
			if (synchronizeAfterStart) void synchronize();
		}
	}
	async function activity() {
		if (!session || !owner || activityPending || busy || Date.now() - lastActivity < 60_000) return;
		const current = owner;
		const previous = session.session_id;
		lastActivity = Date.now();
		activityPending = true;
		try {
			const auth = snapshot.client?.auth;
			const view = sessionView(await required(auth?.activity)(current.signal));
			if (current === owner && view.session_id === previous) install(view);
		} catch {
			// 超时或断网不能算作续期。用户后续前台操作可再试；到期由 /me 复核。
		} finally {
			if (current === owner) activityPending = false;
		}
	}
	async function ignoreExpired(operation: Promise<unknown>) {
		try {
			await operation;
		} catch (error) {
			if (!unauthenticated(error)) throw error;
		}
	}
	async function logout() {
		await act(async () => {
			if (snapshot.status === "onboarding") {
				if (confidentialPending)
					await ignoreExpired(
						required(publicAuth.cancelOidc)({ state: confidentialPending.state }, authSignal(lifetime.signal)),
					);
				forgetOidc();
				signedOut();
				return;
			}
			logoutId ??= session?.session_id;
			forgetOidc();
			detach("signed-out");
			if (logoutId) {
				try {
					await ignoreExpired(makeClient(connection(logoutId)).auth.logout(lifetime.signal));
				} catch (error) {
					detach("error");
					throw error;
				}
			}
			logoutId = undefined;
			requireLogin = false;
			signedOut();
			options.events?.announce();
		});
	}
	async function completeOnboarding(input: MemberOidcOnboardingRequest) {
		if (snapshot.status !== "onboarding") return;
		if (confidentialPending) {
			const { state, previousSessionId } = confidentialPending;
			return confirmConfidentialIssue(async () => {
				if ((await readSessionId()) !== previousSessionId)
					throw new KitError("unauthorized", "浏览器中的账号已切换，请重新开始企业登录");
				return required(publicAuth.completeConfidentialOidcOnboarding)(
					{ ...input, state },
					authSignal(lifetime.signal),
				);
			});
		}
		if (candidate) await onboardWithBearer(input, candidate.access_token);
	}
	async function onboardWithBearer(input: MemberOidcOnboardingRequest, token: string) {
		const auth = makeClient(connection(undefined, token)).auth;
		let view: MemberAuthView;
		try {
			view = await required(auth.completeOidcOnboarding)(input, authSignal(lifetime.signal));
		} catch (error) {
			if (uncertain(error)) {
				await exchange();
				if (!candidate) return;
			} else if (invalidEnterpriseProof(error)) {
				forgetOidc();
				signedOut();
			}
			throw error;
		}
		await exchange(view.member?.member_id);
	}
	async function updatePassword(input: MemberPasswordUpdateRequest) {
		const previous = session;
		if (!options.passwordLogin || !previous) throw new KitError("forbidden", "当前无法更新密码");
		const auth = makeClient(connection(previous.session_id)).auth;
		let issued: CookieMemberAuthView | undefined;
		try {
			issued = await required(auth.updatePassword)(input, authSignal(lifetime.signal));
			if (issued.member.member_id !== previous.member.member_id || issued.session_id === previous.session_id)
				throw new KitError("unauthorized", "更新密码后的会话不匹配");
			await accept(issued);
		} catch (error) {
			if (!issued && !uncertain(error)) throw error;
			requireLogin = true;
			signedOut();
			if (uncertain(error))
				return recoverIssue(
					error,
					(view) =>
						view.member.member_id === previous.member.member_id &&
						view.session_id !== previous.session_id &&
						view.member.has_password === true &&
						(!issued || view.session_id === issued.session_id),
				);
			throw error;
		}
	}
	async function login(input: MemberLoginRequest) {
		if (!options.passwordLogin || logoutId || candidate || confidentialPending)
			throw new KitError("forbidden", "请先完成当前登录操作");
		const previousId = await readSessionId();
		let issued: CookieMemberAuthView | undefined;
		try {
			issued = await required(publicAuth.loginWithCookie)(input, lifetime.signal);
			await accept(issued);
		} catch (error) {
			if (issued || uncertain(error)) {
				requireLogin = true;
				signedOut();
			}
			if (!uncertain(error)) throw error;
			return recoverIssue(error, (view) =>
				issued
					? view.session_id === issued.session_id
					: view.session_id !== previousId && view.member.username === input.username.trim().toLowerCase(),
			);
		}
	}
	function selectAdapter(id?: string) {
		const source = id ? options.sources?.items.find((s) => s.id === id) : undefined;
		if (id !== undefined && !source) throw new KitError("forbidden", "登录来源不可用");
		sourceId = source?.id ?? options.sources?.current;
		return source && options.sources ? options.sources.create(source) : options;
	}
	const beginLogin = (id?: string) =>
		act(async () => {
			if (logoutId || confidentialPending || candidate) throw new KitError("forbidden", "当前无法开始企业登录");
			const adapter = selectAdapter(id);
			if (adapter.confidentialOidc) {
				const previousId = await readSessionId();
				const { authorization_url, state } = await required(publicAuth.startOidc)(
					{ redirect_uri: adapter.confidentialOidc.redirectUri },
					lifetime.signal,
				);
				adapter.confidentialOidc.redirect(authorization_url, previousId, state);
				return;
			}
			if (!adapter.oidc) throw new KitError("forbidden", "当前无法开始企业登录");
			await adapter.oidc.login();
		});
	return {
		mode: options.mode,
		passwordLogin: options.passwordLogin,
		// 注册不签发会话。避免把注册失败写入登录状态，用户可随时回到原登录页。
		register:
			options.passwordLogin && options.registration && publicAuth.register
				? (input) =>
						required(publicAuth.register)(input, authSignal(lifetime.signal)).catch((error) => {
							throw passwordError(error, input);
						})
				: undefined,
		getSnapshot: () => snapshot,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		start: () => {
			started ??= start();
			return started;
		},
		login: (input) => act(() => login(input)),
		loginSources: options.sources?.items,
		loginWithSource: beginLogin,
		loginWithOidc: () => beginLogin(),
		completeOidcOnboarding: (input) =>
			act(() =>
				completeOnboarding(input).catch((error) => {
					throw passwordError(error, input);
				}),
			),
		async adoptOnboarding({ state, expires_at, profile, previousSessionId, sourceId: adopted }) {
			if (adopted !== undefined && !options.sources?.items.some((s) => s.id === adopted))
				throw new KitError("forbidden", "登录来源不可用");
			if (
				busy ||
				session ||
				logoutId ||
				candidate ||
				confidentialPending ||
				lifetime.signal.aborted ||
				!state ||
				!(Date.parse(expires_at) > Date.now()) ||
				(profile !== undefined && !MemberOidcProfileSchema.safeParse(profile).success)
			)
				throw new KitError("conflict", "当前无法接收首次登录信息");
			await act(async () => {
				requireLogin = true;
				sourceId = adopted ?? options.sources?.current;
				beforeExchangeId = previousSessionId;
				confidentialPending = { kind: "onboarding", state, expires_at, profile, previousSessionId };
				showOnboarding(expires_at);
			});
		},
		updatePassword: (input) =>
			act(() =>
				updatePassword(input).catch((error) => {
					throw passwordError(error, input);
				}),
			),
		async restoreCookieSession(sessionId, confirm) {
			if (busy || logoutId || candidate || confidentialPending || lifetime.signal.aborted)
				throw new KitError("conflict", "当前无法接收登录会话");
			await act(async () => {
				// 移交回执后，宿主关窗不会中止主窗的网络请求。限制复核时间，失败后禁止靠聚焦接管 Cookie。
				if (!session) requireLogin = true;
				const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]);
				const view = sessionView(await makeClient(connection(sessionId)).auth.me(signal));
				if (view.session_id !== sessionId || !(await confirm(view)))
					throw new KitError("unauthorized", "登录窗口与工作区身份不一致");
				requireLogin = false;
				memberEndpoint = "available";
				install(view);
			});
		},
		logout,
		retry: () =>
			logoutId
				? logout()
				: snapshot.status === "onboarding"
					? Promise.resolve()
					: candidate
						? act(() => exchange())
						: synchronize(),
		dispose: () => {
			++revision;
			lifetime.abort();
			discardIdentity();
			candidate = null;
			confidentialPending = undefined;
			options.oidc?.clear();
			unsubscribe?.();
			listeners.clear();
		},
	};
}
