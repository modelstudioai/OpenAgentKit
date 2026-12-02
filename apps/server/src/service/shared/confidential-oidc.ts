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
import { createRateLimiter } from "../../utils/rate-limit.ts";
import { OidcAuthService, type VerifiedToken } from "./oidc-auth.ts";

const startTtl = 10 * 60_000;
const onboardingTtl = 5 * 60_000;
const random = () => randomBytes(32).toString("base64url");
const tokenResponse = z.object({
	error: z.string().optional(),
	access_token: z.string().optional(),
	refresh_token: z.string().optional(),
});
const tokenFormat = /^[a-zA-Z0-9_-]{43}$/;
const expired = () => new KitError("unauthorized", "企业登录请求已失效，请重新登录");
const upstreamError = () => new KitError("provider_error", "暂时无法完成企业登录，请重新登录");
const clientCredentialsError = () =>
	new KitError("provider_error", "Keycloak 客户端认证失败，请检查服务端客户端密钥", {
		details: { reason: "oidc_client_authentication_failed" },
	});
const formEncode = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

@Injectable()
export class ConfidentialOidcService implements OnModuleInit, OnModuleDestroy {
	private readonly starts = createRateLimiter({ rps: 5, burst: 50 });
	private cleanupTimer?: ReturnType<typeof setInterval>;

	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(OidcAuthService) private readonly oidc: OidcAuthService,
	) {}

	onModuleInit() {
		if (this.config.authMode !== "oidc" || this.config.oidc?.clientType !== "confidential") return;
		this.cleanupTimer = setInterval(() => {
			// 清理失败将在下次发起登录或下一次定时扫描时重试。请求路径始终校验 expires_at。
			void this.pruneFlows().catch(() => {});
		}, onboardingTtl);
		this.cleanupTimer.unref();
	}

	onModuleDestroy() {
		clearInterval(this.cleanupTimer);
	}

	private client() {
		const oidc = this.config.oidc;
		if (this.config.authMode !== "oidc" || oidc?.clientType !== "confidential")
			throw new KitError("forbidden", "当前部署未启用机密客户端登录");
		return oidc;
	}

	private pruneFlows() {
		return this.db.write((manager) =>
			manager.delete(KitOidcLoginFlowsEntity, { expires_at: LessThanOrEqual(new Date().toISOString()) }),
		);
	}

	private key(origin: string, cookie: string | undefined, state: string) {
		const client = this.client();
		if (!cookie || !tokenFormat.test(cookie) || !tokenFormat.test(state)) throw expired();
		return createHash("sha256")
			.update(JSON.stringify([client.issuer, client.clientId, client.audience, origin, cookie, state]))
			.digest("hex");
	}

	private verifier(seed: string, cookie: string | undefined, state: string) {
		// verifier 需要服务端独立随机种子与浏览器交易 Cookie，轮换 Keycloak 密钥不会改变挑战。
		return createHmac("sha256", seed)
			.update(JSON.stringify([cookie, state]))
			.digest("base64url");
	}

	private registered(origin: string, redirectUri: string) {
		return this.client().redirectUris.includes(redirectUri) && new URL(redirectUri).origin === origin;
	}

	async start(origin: string, redirectUri: string) {
		const client = this.client();
		if (!this.registered(origin, redirectUri))
			throw new KitError("invalid_request", "企业登录回调地址未登记或与网页来源不一致");
		const limit = this.starts.take("oidc-start");
		if (!limit.ok)
			throw new KitError("rate_limited", "企业登录请求过于频繁，请稍后重试", {
				retryable: true,
				details: { retry_after: limit.retryAfterSeconds },
			});
		await this.pruneFlows();
		const state = random();
		const flowCookie = random();
		const seed = random();
		const key = this.key(origin, flowCookie, state);
		const expiresAt = new Date(Date.now() + startTtl).toISOString();
		await this.db.write((manager) =>
			manager.insert(KitOidcLoginFlowsEntity, {
				flow_hash: key,
				redirect_uri: redirectUri,
				stage: "started",
				expires_at: expiresAt,
				proof_json: JSON.stringify(seed),
			}),
		);
		const url = new URL(`${client.issuer}/protocol/openid-connect/auth`);
		url.search = new URLSearchParams({
			client_id: client.clientId,
			response_type: "code",
			response_mode: "fragment",
			scope: "openid",
			redirect_uri: redirectUri,
			state,
			code_challenge_method: "S256",
			code_challenge: createHash("sha256")
				.update(this.verifier(seed, flowCookie, state))
				.digest("base64url"),
		}).toString();
		return { authorizationUrl: url.href, state, flowCookie, expiresAt };
	}

	private async tokenRequest(grant: Record<string, string>) {
		const client = this.client();
		const basic = Buffer.from(`${formEncode(client.clientId)}:${formEncode(client.clientSecret)}`).toString("base64");
		let response: Response;
		let payload: z.infer<typeof tokenResponse> | undefined;
		try {
			response = await fetch(`${client.issuer}/protocol/openid-connect/token`, {
				method: "POST",
				redirect: "error",
				signal: AbortSignal.timeout(10_000),
				headers: { authorization: `Basic ${basic}`, accept: "application/json" },
				body: new URLSearchParams(grant),
			});
			payload = tokenResponse.safeParse(await response.json().catch(() => null)).data;
		} catch {
			throw upstreamError();
		}
		if (!response.ok) {
			if (
				response.status === 401 ||
				payload?.error === "invalid_client" ||
				payload?.error === "invalid_client_credentials"
			)
				throw clientCredentialsError();
			if (payload?.error === "invalid_grant") throw expired();
			throw upstreamError();
		}
		if (typeof payload?.access_token !== "string") throw upstreamError();
		return {
			proof: await this.oidc.requireToken(payload.access_token),
			refresh: typeof payload.refresh_token === "string" ? payload.refresh_token : undefined,
		};
	}

	async complete(
		origin: string,
		cookie: string | undefined,
		input: { redirect_uri: string; state: string; code: string },
	) {
		const key = this.key(origin, cookie, input.state);
		if (!this.registered(origin, input.redirect_uri)) throw expired();
		// 在请求一次性授权码前提交领取，同时移除服务端种子；未知结果不能自动重发。
		const seed = await this.db.transaction(async () => {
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
			const value: unknown = JSON.parse(flow.proof_json);
			if (typeof value !== "string" || !tokenFormat.test(value)) throw expired();
			await this.db.write((manager) =>
				manager.update(KitOidcLoginFlowsEntity, { flow_hash: key }, { stage: "exchanging", proof_json: null }),
			);
			return value;
		});
		try {
			const { proof, refresh } = await this.tokenRequest({
				grant_type: "authorization_code",
				code: input.code,
				code_verifier: this.verifier(seed, cookie, input.state),
				redirect_uri: input.redirect_uri,
			});
			await this.oidc.pruneSessions();
			try {
				return await this.accept(key, proof);
			} catch (error) {
				if (
					!refresh ||
					!(error instanceof KitError) ||
					(error.details as { reason?: string } | undefined)?.reason !== "oidc_token_predates_binding"
				)
					throw error;
				// Keycloak 的 iat 以秒计，与既有公开登录一致，仅对明确拒绝的旧凭据重新取证一次。
				await delay(1000);
				const next = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
				if (next.proof.subjectKey !== proof.subjectKey || next.proof.sessionId !== proof.sessionId) throw expired();
				return await this.accept(key, next.proof);
			}
		} catch (error) {
			await this.db.write((manager) =>
				manager.delete(KitOidcLoginFlowsEntity, { flow_hash: key, stage: "exchanging" }),
			);
			throw error;
		}
	}

	private async accept(key: string, proof: VerifiedToken) {
		return this.db.transaction(async () => {
			const now = Date.now();
			const flow = await this.db.read((manager) =>
				manager.findOne(KitOidcLoginFlowsEntity, {
					where: { flow_hash: key, stage: "exchanging", expires_at: MoreThan(new Date(now).toISOString()) },
					...(this.db.dialect === "sqlite" ? {} : { lock: { mode: "pessimistic_write" as const } }),
				}),
			);
			if (!flow || Date.parse(proof.expiresAt) <= now) throw expired();
			const session = await this.oidc.exchangeVerified(proof, "cookie");
			if (session) {
				await this.db.write((manager) => manager.delete(KitOidcLoginFlowsEntity, { flow_hash: key }));
				return { status: "authenticated" as const, session };
			}
			const expiresAt = new Date(Math.min(now + onboardingTtl, Date.parse(proof.expiresAt))).toISOString();
			await this.db.write((manager) =>
				manager.update(
					KitOidcLoginFlowsEntity,
					{ flow_hash: key },
					{
						stage: "onboarding",
						proof_json: JSON.stringify(proof),
						expires_at: expiresAt,
					},
				),
			);
			return { status: "onboarding" as const, expiresAt };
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
		if (!flow?.proof_json || !this.registered(origin, flow.redirect_uri)) throw expired();
		const proof: VerifiedToken = JSON.parse(flow.proof_json);
		return this.oidc.onboardWithCookie(proof, input, async () => {
			const deleted = await this.db.write((manager) => manager.delete(KitOidcLoginFlowsEntity, pending()));
			if (!deleted.affected) throw expired();
		});
	}

	async cancel(origin: string, cookie: string | undefined, state: string) {
		this.client();
		if (!cookie) return;
		const key = this.key(origin, cookie, state);
		await this.db.write((manager) => manager.delete(KitOidcLoginFlowsEntity, { flow_hash: key }));
	}
}
