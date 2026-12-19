import { createHash, createHmac, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { KitError, type MemberOidcOnboardingRequest } from "@openagentkit/sdk/protocol";
import { LessThanOrEqual, MoreThan } from "typeorm";
import { z } from "zod";
import type { ServerConfig } from "../../config.ts";
import { KitOidcLoginFlowsEntity } from "../../entity/tables/kit-oidc-login-flows.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { oidcClientAuthorization } from "../../utils/oidc-client-authorization.ts";
import { createRateLimiter } from "../../utils/rate-limit.ts";
import { AdminSessionService } from "./admin-session.ts";
import type { AuthenticatedMemberSession } from "./member-auth.ts";
import { OidcAuthService, type VerifiedToken } from "./oidc-auth.ts";

type LoginPurpose = "member" | "admin";
interface OidcCallback {
	redirect_uri: string;
	state: string;
	code: string;
}

const startTtl = 10 * 60_000;
const onboardingTtl = 5 * 60_000;
const random = () => randomBytes(32).toString("base64url");
const oauthErrorResponse = z.object({ error: z.string().optional() });
const tokenResponse = oauthErrorResponse.extend({
	access_token: z.string().optional(),
	refresh_token: z.string().optional(),
	id_token: z.unknown().optional(),
});
const parMetadata = z.object({
	issuer: z.string(),
	pushed_authorization_request_endpoint: z.url({ protocol: /^https?$/ }),
});
const parResponse = z.object({ request_uri: z.url(), expires_in: z.int().positive() });
const tokenFormat = /^[a-zA-Z0-9_-]{43}$/;
const startedFlow = z.object({ seed: z.string().regex(tokenFormat), nonce: z.string().regex(tokenFormat) });
const expired = () => new KitError("unauthorized", "企业登录请求已失效，请重新登录");
const upstreamError = () => new KitError("provider_error", "暂时无法完成企业登录，请重新登录");
const clientCredentialsError = () =>
	new KitError("provider_error", "Keycloak 客户端认证失败，请检查服务端客户端密钥", {
		details: { reason: "oidc_client_authentication_failed" },
	});
const parUnavailable = () =>
	new KitError("provider_error", "Keycloak Realm 未提供可用的 PAR 端点，请检查企业登录配置", {
		details: { reason: "oidc_par_unavailable" },
	});
const parRejected = () =>
	new KitError("provider_error", "Keycloak 未接受 PAR 授权请求，请检查客户端和回调地址配置", {
		details: { reason: "oidc_par_request_failed" },
	});
const clientAuthenticationFailed = (status: number, error?: string) =>
	status === 401 || error === "invalid_client" || error === "invalid_client_credentials";

@Injectable()
export class ConfidentialOidcService implements OnModuleInit, OnModuleDestroy {
	private readonly starts = createRateLimiter({ rps: 5, burst: 50 });
	private cleanupTimer?: ReturnType<typeof setInterval>;
	private parEndpoint?: Promise<URL>;

	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(OidcAuthService) private readonly oidc: OidcAuthService,
		@Inject(AdminSessionService) private readonly adminSessions: AdminSessionService,
	) {}

	private get selected() {
		return this.config.loginSources ? this.oidc.client : this.config.oidc;
	}
	onModuleInit() {
		if (!this.selected && !this.config.loginSources?.providers.length) return;
		this.cleanupTimer = setInterval(() => {
			// 清理失败将在下次发起登录或下一次定时扫描时重试。请求路径始终校验 expires_at。
			void this.pruneFlows().catch(() => {});
		}, onboardingTtl);
		this.cleanupTimer.unref();
	}

	onModuleDestroy() {
		clearInterval(this.cleanupTimer);
	}

	private client(purpose: LoginPurpose = "member") {
		const oidc = this.selected;
		if (oidc?.clientType !== "confidential") throw new KitError("forbidden", "当前部署未启用机密客户端登录");
		if (purpose === "admin" && !oidc.groups?.adminRedirectUri)
			throw new KitError("forbidden", "当前部署未启用管理员企业登录");
		return oidc;
	}

	private pruneFlows() {
		return this.db.write((manager) =>
			manager.delete(KitOidcLoginFlowsEntity, { expires_at: LessThanOrEqual(new Date().toISOString()) }),
		);
	}

	private key(origin: string, cookie: string | undefined, state: string, purpose: LoginPurpose = "member") {
		const client = purpose === "member" ? this.selected : this.client(purpose);
		if (!client) throw expired();
		if (!cookie || !tokenFormat.test(cookie) || !tokenFormat.test(state)) throw expired();
		const parts = [client.issuer, client.clientId, client.audience, origin, cookie, state];
		if (client.endpoints)
			parts.push(
				purpose,
				this.config.loginSources?.providers.find((s) => s.client === client)?.id ?? "",
				client.endpoints.authorization,
			);
		if (client.clientType === "public") parts.push("public");
		if (purpose === "admin") parts.push(purpose, client.groups?.admin ?? "", client.groups!.adminRedirectUri!);
		return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
	}

	private verifier(seed: string, cookie: string | undefined, state: string) {
		// verifier 需要服务端独立随机种子与浏览器交易 Cookie，轮换 Keycloak 密钥不会改变挑战。
		return createHmac("sha256", seed)
			.update(JSON.stringify([cookie, state]))
			.digest("base64url");
	}

	private registered(origin: string, redirectUri: string, purpose: LoginPurpose = "member") {
		const client = this.client(purpose);
		const registered =
			purpose === "admin" ? client.groups?.adminRedirectUri === redirectUri : client.redirectUris.includes(redirectUri);
		return registered && new URL(redirectUri).origin === origin;
	}

	private async limitStarts(purpose: LoginPurpose) {
		const limit = this.starts.take(purpose);
		if (!limit.ok)
			throw new KitError("rate_limited", "企业登录请求过于频繁，请稍后重试", {
				retryable: true,
				details: { retry_after: limit.retryAfterSeconds },
			});
		await this.pruneFlows();
	}

	private onboarding(proof: VerifiedToken) {
		const expiresAt = new Date(Math.min(Date.now() + onboardingTtl, Date.parse(proof.expiresAt))).toISOString();
		const { preferredUsername, displayName, email } = proof.profile;
		return {
			status: "onboarding" as const,
			expiresAt,
			profile: { subject: proof.subject, preferred_username: preferredUsername, display_name: displayName, email },
		};
	}

	async exchangePublic(origin: string, token: string, link?: AuthenticatedMemberSession) {
		if (this.selected?.clientType !== "public") throw expired();
		const proof = await this.oidc.requireToken(token);
		await this.oidc.pruneSessions();
		const session = await this.oidc.exchangeVerified(proof, "cookie", link);
		if (session) return { status: "authenticated" as const, session };
		await this.limitStarts("member");
		const state = random(),
			flowCookie = random();
		const pending = this.onboarding(proof);
		await this.db.write((m) =>
			m.insert(KitOidcLoginFlowsEntity, {
				flow_hash: this.key(origin, flowCookie, state),
				redirect_uri: origin,
				stage: "onboarding",
				proof_json: JSON.stringify(proof),
				expires_at: pending.expiresAt,
			}),
		);
		return { ...pending, state, flowCookie };
	}

	async start(origin: string, redirectUri: string, purpose: LoginPurpose = "member") {
		const client = this.client(purpose);
		if (!this.registered(origin, redirectUri, purpose))
			throw new KitError("invalid_request", "企业登录回调地址未登记或与网页来源不一致");
		await this.limitStarts(purpose);
		const state = random();
		const flowCookie = random();
		const seed = random();
		const nonce = random();
		const key = this.key(origin, flowCookie, state, purpose);
		const params = new URLSearchParams({
			client_id: client.clientId,
			response_type: "code",
			response_mode: "fragment",
			scope: "openid",
			prompt: "login",
			redirect_uri: redirectUri,
			state,
			nonce,
			code_challenge_method: "S256",
			code_challenge: createHash("sha256")
				.update(this.verifier(seed, flowCookie, state))
				.digest("base64url"),
		});
		const url = new URL(client.endpoints?.authorization ?? `${client.issuer}/protocol/openid-connect/auth`);
		url.search = client.parEnabled
			? new URLSearchParams({
					client_id: client.clientId,
					request_uri: await this.pushAuthorization(params),
				}).toString()
			: params.toString();
		const expiresAt = new Date(Date.now() + startTtl).toISOString();
		await this.db.write((manager) =>
			manager.insert(KitOidcLoginFlowsEntity, {
				flow_hash: key,
				redirect_uri: redirectUri,
				stage: "started",
				expires_at: expiresAt,
				proof_json: JSON.stringify({ seed, nonce }),
			}),
		);
		return { authorizationUrl: url.href, state, flowCookie, expiresAt };
	}

	private async requestJson(url: string | URL, init?: RequestInit) {
		try {
			const response = await fetch(url, {
				...init,
				redirect: "error",
				signal: AbortSignal.timeout(10_000),
			});
			const data: unknown = await response.json().catch(() => null);
			return { response, data };
		} catch {
			throw upstreamError();
		}
	}

	private requestWithClientCredentials(url: string | URL, body: URLSearchParams) {
		const client = this.client();
		return this.requestJson(url, {
			method: "POST",
			headers: {
				authorization: oidcClientAuthorization(client.clientId, client.clientSecret),
				accept: "application/json",
			},
			body,
		});
	}

	private async discoverParEndpoint() {
		const { issuer } = this.client();
		const { response, data } = await this.requestJson(`${issuer}/.well-known/openid-configuration`, {
			headers: { accept: "application/json" },
		});
		const metadata = parMetadata.safeParse(data);
		if (!response.ok || !metadata.success || metadata.data.issuer !== issuer) throw parUnavailable();
		const endpoint = new URL(metadata.data.pushed_authorization_request_endpoint);
		const realm = new URL(issuer);
		if (
			endpoint.origin !== realm.origin ||
			!endpoint.pathname.startsWith(`${realm.pathname}/`) ||
			endpoint.username ||
			endpoint.password ||
			endpoint.search ||
			endpoint.hash
		)
			throw parUnavailable();
		return endpoint;
	}

	private async pushAuthorization(params: URLSearchParams) {
		this.parEndpoint ??= this.discoverParEndpoint().catch((error: unknown) => {
			this.parEndpoint = undefined;
			throw error;
		});
		const endpoint = await this.parEndpoint;
		const { response, data } = await this.requestWithClientCredentials(endpoint, params);
		if (!response.ok) {
			const error = oauthErrorResponse.safeParse(data).data?.error;
			if (clientAuthenticationFailed(response.status, error)) throw clientCredentialsError();
			throw parRejected();
		}
		const result = parResponse.safeParse(data);
		if (!result.success) throw parRejected();
		return result.data.request_uri;
	}

	private async tokenRequest(grant: Record<string, string>) {
		const { issuer } = this.client();
		const { response, data } = await this.requestWithClientCredentials(
			this.client().endpoints?.token ?? `${issuer}/protocol/openid-connect/token`,
			new URLSearchParams(grant),
		);
		const payload = tokenResponse.safeParse(data).data;
		if (!response.ok) {
			if (clientAuthenticationFailed(response.status, payload?.error)) throw clientCredentialsError();
			if (payload?.error === "invalid_grant") throw expired();
			throw upstreamError();
		}
		if (typeof payload?.access_token !== "string") throw upstreamError();
		return {
			proof: await this.oidc.requireToken(payload.access_token),
			accessToken: payload.access_token,
			idToken: payload.id_token,
			refresh: typeof payload.refresh_token === "string" ? payload.refresh_token : undefined,
		};
	}

	complete(origin: string, cookie: string | undefined, input: OidcCallback, link?: AuthenticatedMemberSession) {
		return this.exchange(origin, cookie, input, "member", async (key, proof, refresh) => {
			await this.oidc.pruneSessions();
			try {
				return await this.accept(key, proof, link);
			} catch (error) {
				if (
					!refresh ||
					!(error instanceof KitError) ||
					(error.details as { reason?: string } | undefined)?.reason !== "oidc_token_predates_binding"
				)
					throw error;
				// Keycloak 的 iat 以秒计，仅对明确拒绝的旧凭据重新取证一次。
				await delay(1000);
				const next = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
				if (next.proof.subjectKey !== proof.subjectKey || next.proof.sessionId !== proof.sessionId) throw expired();
				return this.accept(key, { ...next.proof, profile: proof.profile }, link);
			}
		});
	}

	completeAdmin(origin: string, cookie: string | undefined, input: OidcCallback) {
		return this.exchange(origin, cookie, input, "admin", async (key, proof) => {
			const authorization = await this.adminSessions.authorizeLogin(proof, this.selected);
			return this.oidc.withAdminBinding(proof, async (binding) => {
				await this.requireExchanging(key, Date.now());
				const issued = await this.adminSessions.issue(authorization, binding);
				await this.db.write((manager) => manager.delete(KitOidcLoginFlowsEntity, { flow_hash: key }));
				return issued;
			});
		});
	}

	private async exchange<T>(
		origin: string,
		cookie: string | undefined,
		input: OidcCallback,
		purpose: LoginPurpose,
		accept: (key: string, proof: VerifiedToken, refresh?: string) => Promise<T>,
	) {
		const key = this.key(origin, cookie, input.state, purpose);
		if (!this.registered(origin, input.redirect_uri, purpose)) throw expired();
		// 在换码前提交领取并清除 PKCE 种子和 nonce。结果未知时重新发起登录。
		const { seed, nonce } = await this.db.transaction(async () => {
			const flow = await this.db.read((manager) =>
				manager.findOne(KitOidcLoginFlowsEntity, {
					where: {
						flow_hash: key,
						redirect_uri: input.redirect_uri,
						stage: "started",
						expires_at: MoreThan(new Date().toISOString()),
					},
					...(this.db.dialect === "sqlite" ? {} : { lock: { mode: "pessimistic_write" as const } }),
				}),
			);
			if (!flow?.proof_json) throw expired();
			const parsed = startedFlow.safeParse(JSON.parse(flow.proof_json));
			if (!parsed.success) throw expired();
			await this.db.write((manager) =>
				manager.update(KitOidcLoginFlowsEntity, { flow_hash: key }, { stage: "exchanging", proof_json: null }),
			);
			return parsed.data;
		});
		try {
			const {
				proof: accessProof,
				refresh,
				idToken,
				accessToken,
			} = await this.tokenRequest({
				grant_type: "authorization_code",
				code: input.code,
				code_verifier: this.verifier(seed, cookie, input.state),
				redirect_uri: input.redirect_uri,
			});
			const proof = await this.oidc.verifyConfidentialLogin({
				idToken,
				nonce,
				proof: accessProof,
				accessToken,
				purpose,
			});
			return await accept(key, proof, refresh);
		} catch (error) {
			await this.db.write((manager) =>
				manager.delete(KitOidcLoginFlowsEntity, { flow_hash: key, stage: "exchanging" }),
			);
			throw error;
		}
	}

	private async requireExchanging(key: string, now: number) {
		const flow = await this.db.read((manager) =>
			manager.findOne(KitOidcLoginFlowsEntity, {
				where: { flow_hash: key, stage: "exchanging", expires_at: MoreThan(new Date(now).toISOString()) },
				...(this.db.dialect === "sqlite" ? {} : { lock: { mode: "pessimistic_write" as const } }),
			}),
		);
		if (!flow) throw expired();
	}

	private async accept(key: string, proof: VerifiedToken, link?: AuthenticatedMemberSession) {
		return this.db.transaction(async () => {
			const now = Date.now();
			await this.requireExchanging(key, now);
			if (Date.parse(proof.expiresAt) <= now) throw expired();
			const session = await this.oidc.exchangeVerified(proof, "cookie", link);
			if (session) {
				await this.db.write((manager) => manager.delete(KitOidcLoginFlowsEntity, { flow_hash: key }));
				return { status: "authenticated" as const, session };
			}
			const pending = this.onboarding(proof);
			await this.db.write((manager) =>
				manager.update(
					KitOidcLoginFlowsEntity,
					{ flow_hash: key },
					{
						stage: "onboarding",
						proof_json: JSON.stringify(proof),
						expires_at: pending.expiresAt,
					},
				),
			);
			return pending;
		});
	}

	async onboard(origin: string, cookie: string | undefined, input: MemberOidcOnboardingRequest, state: string) {
		const key = this.key(origin, cookie, state);
		const pending = () => ({
			flow_hash: key,
			stage: "onboarding" as const,
			expires_at: MoreThan(new Date().toISOString()),
		});
		const flow = await this.db.read((manager) => manager.findOneBy(KitOidcLoginFlowsEntity, pending()));
		if (
			!flow?.proof_json ||
			(this.selected?.clientType === "public"
				? flow.redirect_uri !== origin
				: !this.registered(origin, flow.redirect_uri))
		)
			throw expired();
		const proof: VerifiedToken = JSON.parse(flow.proof_json);
		return this.oidc.onboardWithCookie(proof, input, async () => {
			const deleted = await this.db.write((manager) => manager.delete(KitOidcLoginFlowsEntity, pending()));
			if (!deleted.affected) throw expired();
		});
	}

	async cancel(origin: string, cookie: string | undefined, state: string, purpose: LoginPurpose = "member") {
		if (purpose === "admin") this.client(purpose);
		if (!cookie) return;
		const key = this.key(origin, cookie, state, purpose);
		await this.db.write((manager) => manager.delete(KitOidcLoginFlowsEntity, { flow_hash: key }));
	}
}
