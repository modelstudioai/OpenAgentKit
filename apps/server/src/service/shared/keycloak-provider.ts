import { createHash } from "node:crypto";
import { toUSVString } from "node:util";
import { KitError, OidcSubjectSchema } from "@openagentkit/sdk/protocol";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { z } from "zod";
import type { OidcConfig } from "../../config.ts";
import type { VerifiedToken } from "../../login-types.ts";
import { oidcSubjectKey } from "../../utils/identity-types.ts";

export type { VerifiedToken } from "../../login-types.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const invalidIdToken = () =>
	new KitError("unauthorized", "Keycloak 身份令牌校验失败，请重新登录", {
		details: { reason: "oidc_id_token_invalid" },
	});
const verificationUnavailable = () =>
	new KitError("provider_error", "暂时无法验证企业登录，请稍后重试", { retryable: true });
const emailClaim = z.email().max(254);
const userInfoClaims = z.record(z.string(), z.unknown());

function profileFromClaims(claims: Record<string, unknown>): VerifiedToken["profile"] {
	const preferredUsername =
		typeof claims.preferred_username === "string" ? claims.preferred_username.trim() || undefined : undefined;
	const name = typeof claims.name === "string" ? claims.name.trim() : undefined;
	const email = claims.email_verified === true ? emailClaim.safeParse(claims.email) : undefined;
	const displayName = toUSVString((name || "").replaceAll("\u0000", "").slice(0, 32));
	return { preferredUsername, displayName: displayName || undefined, ...(email?.success ? { email: email.data } : {}) };
}

function isInvalidToken(error: unknown): boolean {
	return (
		error instanceof errors.JWTExpired ||
		error instanceof errors.JWTClaimValidationFailed ||
		error instanceof errors.JWTInvalid ||
		error instanceof errors.JWSInvalid ||
		error instanceof errors.JWSSignatureVerificationFailed ||
		error instanceof errors.JOSEAlgNotAllowed ||
		error instanceof errors.JWKSNoMatchingKey ||
		error instanceof errors.JWKSMultipleMatchingKeys
	);
}

export class OidcProvider {
	readonly issuerKey: string;
	private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
	constructor(readonly config: OidcConfig) {
		this.issuerKey = digest(config.issuer);
		this.jwks = createRemoteJWKSet(
			new URL(config.endpoints?.jwks ?? `${config.issuer}/protocol/openid-connect/certs`),
			{
				timeoutDuration: 3000,
			},
		);
	}
	keyOf(value: string) {
		return oidcSubjectKey(this.config.issuer, value);
	}

	async verify(token?: string): Promise<VerifiedToken | null> {
		if (!token) return null;
		const { jwks, config } = this;
		try {
			const { payload } = await jwtVerify(token, jwks, {
				algorithms: ["RS256"],
				issuer: config.issuer,
				audience: config.audience,
				requiredClaims: ["sub", "jti", "iat", "exp", "azp", "typ"],
			});
			const { sub, jti, iat, exp } = payload;
			if (
				payload.typ !== "Bearer" ||
				payload.azp !== config.clientId ||
				!OidcSubjectSchema.safeParse(sub).success ||
				typeof sub !== "string" ||
				typeof jti !== "string" ||
				!jti ||
				typeof iat !== "number" ||
				!Number.isSafeInteger(iat) ||
				iat <= 0 ||
				iat * 1000 > Date.now() ||
				typeof exp !== "number" ||
				!Number.isSafeInteger(exp) ||
				exp <= iat ||
				exp >= 8_640_000_000_000
			) {
				return null;
			}
			const groups = config.groups;
			const claims = payload.groups;
			const ungrouped = claims === undefined || (Array.isArray(claims) && claims.length === 0);
			const allowedGroups =
				groups && Array.isArray(claims) && claims.every((group) => typeof group === "string")
					? [groups.admin, groups.user].filter((group): group is string => !!group && claims.includes(group))
					: undefined;
			return {
				subject: sub,
				sessionId: typeof payload.sid === "string" ? payload.sid : undefined,
				subjectKey: this.keyOf(sub),
				tokenKey: this.keyOf(jti),
				issuedAt: iat * 1000,
				expiresAt: new Date(exp * 1000).toISOString(),
				profile: profileFromClaims(payload),
				...(allowedGroups ? { groups: allowedGroups } : {}),
				...(groups && ungrouped ? { ungrouped: true } : {}),
			};
		} catch (error) {
			if (isInvalidToken(error)) return null;
			throw verificationUnavailable();
		}
	}

	async readUserInfo(accessToken: string, subject: string): Promise<VerifiedToken["profile"] | undefined> {
		const { config } = this;
		try {
			if (config.endpoints && !config.endpoints.userInfo) return;
			const response = await fetch(config.endpoints?.userInfo ?? `${config.issuer}/protocol/openid-connect/userinfo`, {
				headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
				redirect: "error",
				signal: AbortSignal.timeout(3000),
			});
			if (!response.ok) {
				await response.body?.cancel();
				return;
			}
			const claims = userInfoClaims.safeParse(await response.json());
			if (claims.success && claims.data.sub === subject) return profileFromClaims(claims.data);
		} catch {
			// 用户资料为可选项，查询失败时使用已验证令牌中可用的字段。
		}
	}

	async verifyIdToken(idToken: unknown, nonce: string, proof: VerifiedToken) {
		if (typeof idToken !== "string" || !idToken) throw invalidIdToken();
		const { jwks, config } = this;
		const { payload } = await jwtVerify(idToken, jwks, {
			algorithms: ["RS256"],
			issuer: config.issuer,
			audience: config.clientId,
			requiredClaims: ["sub", "iat", "exp", "nonce"],
		}).catch((error: unknown) => {
			if (isInvalidToken(error)) throw invalidIdToken();
			throw verificationUnavailable();
		});
		if (
			payload.nonce !== nonce ||
			payload.sub !== proof.subject ||
			(payload.azp !== undefined && payload.azp !== config.clientId) ||
			(Array.isArray(payload.aud) && payload.aud.some((audience) => audience !== config.clientId)) ||
			typeof payload.iat !== "number" ||
			!Number.isSafeInteger(payload.iat) ||
			payload.iat <= 0 ||
			payload.iat * 1000 > Date.now()
		)
			throw invalidIdToken();
		const profile = profileFromClaims(payload);
		return profile;
	}
}
export class KeycloakProvider extends OidcProvider {}
