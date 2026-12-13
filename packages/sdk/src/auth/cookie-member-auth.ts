import { AbortScope } from "../internal/abort-scope.ts";
import { abortableResponse } from "../internal/body.ts";
import {
	type CookieMemberAuthView,
	CookieMemberAuthViewSchema,
	errorFromResponse,
	KitError,
	type MemberAuthView,
	type MemberLoginRequest,
	type MemberOidcOnboardingRequest,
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

/** 由浏览器宿主提供前台交互和跨标签通知。SDK core 不创建 DOM 监听或访问存储。 */
export interface CookieMemberAuthOptions {
	baseUrl: string;
	mode: "member" | "anonymous" | "oidc";
	passwordLogin: boolean;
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
	restoreCookieSession(sessionId: string, confirm: (view: CookieMemberAuthView) => Promise<boolean>): Promise<void>;
} {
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
	let beforeExchangeId: string | undefined;
	let requireLogin = options.restoreExistingCookie === false;
	let memberEndpoint: "unknown" | "available" | "missing" = "unknown";

	function publish(patch: Partial<MemberAuthSnapshot>) {
		if (lifetime.signal.aborted) return;
		snapshot = { ...snapshot, ...patch };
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
	function detach(status: MemberAuthSnapshot["status"]) {
		discardIdentity();
		publish({ status, member: null, client: null, chatProvider: null, generation: snapshot.generation + 1 });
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
			const view = await publicAuth.me(lifetime.signal);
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
			return (await publicAuth.me(lifetime.signal)).session_id;
		} catch (error) {
			if (!unauthenticated(error)) throw error;
			return undefined;
		}
	}
	async function accept(issued: CookieMemberAuthView) {
		// 验证浏览器实际保存了本次签发的 Cookie；第三方 Cookie 被拦或并行换号均不能借用另一会话。
		const expected = sessionView(issued);
		let view: CookieMemberAuthView;
		try {
			view = sessionView(await makeClient(connection(expected.session_id)).auth.me(lifetime.signal));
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
		requireLogin = false;
		memberEndpoint = "available";
		install(view);
		options.events?.announce();
	}
	async function recoverIssue(error: unknown, matches: (view: CookieMemberAuthView) => boolean) {
		// 写入可能已完成：仅查询当前 Cookie，绝不自动重放登录或兑换。
		try {
			const view = sessionView(await publicAuth.me(lifetime.signal));
			if (matches(view)) {
				await accept(view);
				return;
			}
		} catch {
			/* 保留原始签发错误供显式重试。 */
		}
		throw error;
	}
	function showOnboarding(expiresAt: string) {
		detach("onboarding");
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
			await required(publicAuth.cancelOidc)({ state: flow.state }, lifetime.signal);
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
			{ redirect_uri: browser.redirectUri, state: flow.state, code: flow.code },
			lifetime.signal,
		);
		if (response.status === "authenticated") {
			await confirmConfidentialIssue(async () => response.session);
			return;
		}
		const pending: ConfidentialOidcPending = {
			kind: "onboarding",
			state: flow.state,
			expires_at: response.expires_at,
			previousSessionId: beforeExchangeId,
		};
		browser.savePending(pending);
		confidentialPending = pending;
		showOnboarding(pending.expires_at);
	}
	async function exchange(expectedMember?: string, allowRefresh = true): Promise<void> {
		if (!candidate) throw new KitError("unauthorized", "请重新进行企业登录");
		const token = candidate.access_token;
		let issued: CookieMemberAuthView | undefined;
		try {
			issued = await required(publicAuth.exchangeOidcWithCookie)(token, lifetime.signal);
			await accept(issued);
		} catch (error) {
			if (allowRefresh && reason(error) === "oidc_token_predates_binding" && options.oidc) {
				// Keycloak 的 iat 精确到秒。同秒登录只对服务端明确拒绝的凭据重新取证。
				await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
				lifetime.signal.throwIfAborted();
				candidate = await options.oidc.refresh();
				return exchange(expectedMember, false);
			}
			if (reason(error) === "oidc_onboarding_required") {
				showOnboarding(candidate.expires_at);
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
	async function restoreLogin() {
		if (options.confidentialOidc && (await resumeConfidential(options.confidentialOidc))) return;
		candidate = (await options.oidc?.restore()) ?? null;
		if (lifetime.signal.aborted) return;
		if (!candidate) return requireLogin ? signedOut() : synchronize();
		await act(async () => {
			beforeExchangeId = await readSessionId();
			await exchange();
		}, false);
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
		} catch (error) {
			if (!lifetime.signal.aborted) {
				forgetOidc();
				signedOut();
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
			if (confidentialPending)
				await ignoreExpired(required(publicAuth.cancelOidc)({ state: confidentialPending.state }, lifetime.signal));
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
				return required(publicAuth.completeConfidentialOidcOnboarding)({ ...input, state }, lifetime.signal);
			});
		}
		if (candidate) await onboardWithBearer(input, candidate.access_token);
	}
	async function onboardWithBearer(input: MemberOidcOnboardingRequest, token: string) {
		const auth = makeClient(connection(undefined, token)).auth;
		let view: MemberAuthView;
		try {
			view = await required(auth.completeOidcOnboarding)(input, lifetime.signal);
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
	return {
		mode: options.mode,
		passwordLogin: options.passwordLogin,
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
		loginWithOidc: () =>
			act(async () => {
				if (options.confidentialOidc && !logoutId && !confidentialPending) {
					const previousId = await readSessionId();
					const { authorization_url, state } = await required(publicAuth.startOidc)(
						{ redirect_uri: options.confidentialOidc.redirectUri },
						lifetime.signal,
					);
					options.confidentialOidc.redirect(authorization_url, previousId, state);
					return;
				}
				if (logoutId || !options.oidc) throw new KitError("forbidden", "当前无法开始企业登录");
				await options.oidc.login();
			}),
		completeOidcOnboarding: (input) => act(() => completeOnboarding(input)),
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
		retry: () => (logoutId ? logout() : candidate ? act(() => exchange()) : synchronize()),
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
