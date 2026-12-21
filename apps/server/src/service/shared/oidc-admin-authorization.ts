import { Inject, Injectable } from "@nestjs/common";
import { KitError } from "@openagentkit/sdk/protocol";
import { z } from "zod";
import type { ServerConfig } from "../../config.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { oidcClientAuthorization } from "../../utils/oidc-client-authorization.ts";

const authorizationWindowMs = 60_000;
const adminApiScope = "kc-admin-api";
const serviceToken = z.object({ access_token: z.string().min(1) });
const grantError = z.object({ error: z.string() });
const user = z.object({ id: z.string(), enabled: z.boolean() });
const memberships = z.array(z.object({ path: z.string() }));

@Injectable()
export class OidcAdminAuthorizationService {
	constructor(@Inject(KIT_CONFIG) private readonly config: ServerConfig) {}

	/** 使用同一 Client 的只读服务账号检查当前 Realm 用户和完整 Group 路径。 */
	async verify(subject: string): Promise<string | undefined> {
		const { oidc } = this.config;
		if (oidc?.clientType !== "confidential" || !oidc.groups?.admin || subject === "." || subject === "..") return;
		const { issuer, clientId, clientSecret, adminApiUrl, groups } = oidc;
		const expiresAt = new Date(Date.now() + authorizationWindowMs).toISOString();
		const signal = AbortSignal.timeout(5_000);
		try {
			const accessToken = await this.serviceAccountToken(issuer, clientId, clientSecret, signal);
			const request: RequestInit = {
				headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
				redirect: "error",
				signal,
			};
			const userUrl = `${adminApiUrl}/users/${encodeURIComponent(subject)}`;
			const account = await fetch(userUrl, request);
			if (account.status === 404) return;
			if (!account.ok) throw new Error();
			const current = user.parse(await account.json());
			if (current.id !== subject) throw new Error();
			if (!current.enabled) return;

			const responseGroups = await fetch(`${userUrl}/groups`, request);
			if (responseGroups.status === 404) return;
			if (!responseGroups.ok) throw new Error();
			const assigned = memberships.parse(await responseGroups.json());
			return assigned.some(({ path }) => path === groups.admin) ? expiresAt : undefined;
		} catch {
			throw new KitError("provider_error", "无法复核 Keycloak 管理员权限，请检查服务账号和管理接口配置", {
				retryable: true,
				details: { reason: "oidc_admin_authorization_unavailable" },
			});
		}
	}

	private async serviceAccountToken(issuer: string, clientId: string, clientSecret: string, signal: AbortSignal) {
		const endpoint = `${issuer}/protocol/openid-connect/token`;
		const headers = { authorization: oidcClientAuthorization(clientId, clientSecret), accept: "application/json" };
		const body = new URLSearchParams({ grant_type: "client_credentials", scope: adminApiScope });
		let response = await fetch(endpoint, { method: "POST", headers, body, redirect: "error", signal });
		const error = response.status === 400 && grantError.safeParse(await response.json()).data?.error;
		if (error === "invalid_scope") {
			// 旧 Keycloak 服务不提供该 scope。是否允许读取仍由 Admin REST API 决定。
			body.delete("scope");
			response = await fetch(endpoint, { method: "POST", headers, body, redirect: "error", signal });
		}
		if (!response.ok) throw new Error();
		return serviceToken.parse(await response.json()).access_token;
	}
}
