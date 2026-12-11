import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { type AdminCookieSessionView, KitError } from "@openagentkit/sdk/protocol";
import { LessThan, LessThanOrEqual, MoreThan } from "typeorm";
import type { ServerConfig } from "../../config.ts";
import { KitAdminSessionsEntity } from "../../entity/tables/kit-admin-sessions.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { type AuthStreamBinding, expiringAuthStream, watchSessionStream } from "../../utils/expiring-auth-stream.ts";
import {
	type AuthenticatedAdminSession,
	KIT_SESSION_IDLE_MS,
	KIT_SESSION_MAX_AGE_MS,
	oidcAdminSubject,
	sessionActivityExpiresAt,
} from "../../utils/identity-types.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { OidcAdminAuthorizationService } from "./oidc-admin-authorization.ts";
import type { VerifiedToken } from "./oidc-auth.ts";

interface AdminLoginAuthorization {
	subject: string;
	keycloakSub: string;
	proofExpiresAt: string;
	authorizationExpiresAt: string;
}

type AuthorizedSessionRecord = KitAdminSessionsEntity & {
	keycloak_sub: string;
	authorization_expires_at: string;
};

const tokenPrefix = "kit_admin_session_";
const tokenPattern = /^kit_admin_session_[A-Za-z0-9_-]{43}$/;
const unauthorized = () => new KitError("unauthorized", "管理员会话已失效，请重新登录");
const groupRequired = () =>
	new KitError("forbidden", "企业账号没有管理端访问权限", {
		details: { reason: "oidc_admin_group_required" },
	});
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

@Injectable()
export class AdminSessionService {
	private readonly streams = new Map<string, Set<AbortController>>();
	private readonly checks = new Map<string, Promise<AuthorizedSessionRecord>>();

	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(OidcAdminAuthorizationService) private readonly authorization: OidcAdminAuthorizationService,
	) {}

	private configured() {
		const { oidc } = this.config;
		if (oidc?.clientType !== "confidential" || !oidc.groups)
			throw new KitError("forbidden", "当前部署未启用管理员企业登录");
		return { oidc, groups: oidc.groups };
	}

	private tokenHash(token: string) {
		const { oidc, groups } = this.configured();
		return hash(JSON.stringify([oidc.issuer, oidc.clientId, oidc.audience, groups.admin, token]));
	}

	async authorizeLogin(proof: VerifiedToken): Promise<AdminLoginAuthorization> {
		const { groups } = this.configured();
		if (!proof.groups?.includes(groups.admin)) throw groupRequired();
		if (!(Date.parse(proof.expiresAt) > Date.now())) throw unauthorized();
		const authorizationExpiresAt = await this.authorization.verify(proof.subject);
		if (!authorizationExpiresAt) throw groupRequired();
		return {
			subject: oidcAdminSubject(proof.subjectKey),
			keycloakSub: proof.subject,
			proofExpiresAt: proof.expiresAt,
			authorizationExpiresAt,
		};
	}

	async issue(authorization: AdminLoginAuthorization) {
		const now = Date.now();
		const createdAt = new Date(now).toISOString();
		const { subject, keycloakSub, proofExpiresAt, authorizationExpiresAt } = authorization;
		if (proofExpiresAt <= createdAt || authorizationExpiresAt <= createdAt) throw unauthorized();
		const expiresAt = new Date(now + KIT_SESSION_IDLE_MS).toISOString();
		const token = tokenPrefix + randomBytes(32).toString("base64url");
		await this.db.write(async (manager) => {
			await manager.delete(KitAdminSessionsEntity, { expires_at: LessThanOrEqual(createdAt) });
			await manager.insert(KitAdminSessionsEntity, {
				token_hash: this.tokenHash(token),
				subject,
				expires_at: expiresAt,
				created_at: createdAt,
				keycloak_sub: keycloakSub,
				authorization_expires_at: authorizationExpiresAt,
			});
		});
		return {
			token,
			absoluteExpiresAt: new Date(now + KIT_SESSION_MAX_AGE_MS).toISOString(),
			view: {
				subject,
				role: "admin" as const,
				session_id: hash(`kit-admin-session-id:${token}`),
				expires_at: expiresAt,
			},
		};
	}

	private async requireActive(tokenHash: string, lock = false) {
		const record = await this.db.read((manager) =>
			manager.findOne(KitAdminSessionsEntity, {
				where: { token_hash: tokenHash },
				...(lock && this.db.dialect !== "sqlite" ? { lock: { mode: "pessimistic_write" as const } } : {}),
			}),
		);
		if (!record || !(Date.parse(record.expires_at) > Date.now())) throw unauthorized();
		return record;
	}

	private async authorizationRecord(tokenHash: string): Promise<AuthorizedSessionRecord> {
		const record = await this.requireActive(tokenHash);
		const { keycloak_sub, authorization_expires_at } = record;
		if (!keycloak_sub || !authorization_expires_at) throw unauthorized();
		return { ...record, keycloak_sub, authorization_expires_at };
	}

	private async recheck(record: AuthorizedSessionRecord) {
		const tokenHash = record.token_hash;
		const expiresAt = await this.authorization.verify(record.keycloak_sub);
		if (!expiresAt) {
			await this.revoke(tokenHash);
			throw unauthorized();
		}
		await this.db.write((manager) =>
			manager.update(
				KitAdminSessionsEntity,
				{
					token_hash: tokenHash,
					expires_at: MoreThan(new Date().toISOString()),
					authorization_expires_at: LessThan(expiresAt),
				},
				{ authorization_expires_at: expiresAt },
			),
		);
		const current = await this.authorizationRecord(tokenHash);
		if (current.authorization_expires_at <= new Date().toISOString()) throw unauthorized();
		return current;
	}

	private async requireAuthorized(tokenHash: string) {
		const record = await this.authorizationRecord(tokenHash);
		if (record.authorization_expires_at > new Date().toISOString()) return record;
		const checking = this.checks.get(tokenHash);
		if (checking) return checking;
		const pending = this.recheck(record).finally(() => this.checks.delete(tokenHash));
		this.checks.set(tokenHash, pending);
		return pending;
	}

	async resolve(
		token: string | undefined,
		purpose: "access" | "logout" = "access",
	): Promise<AuthenticatedAdminSession> {
		const { oidc } = this.config;
		if (oidc?.clientType !== "confidential" || !oidc.groups) throw unauthorized();
		if (!token || !tokenPattern.test(token)) throw unauthorized();
		const tokenHash = this.tokenHash(token);
		const record = await (purpose === "logout" ? this.requireActive(tokenHash) : this.requireAuthorized(tokenHash));
		return {
			tokenHash,
			identity: { role: "admin", subject: record.subject },
			keycloakSub: record.keycloak_sub,
			sessionId: hash(`kit-admin-session-id:${token}`),
			expiresAt: record.expires_at,
		};
	}

	async activity(session: AuthenticatedAdminSession): Promise<AdminCookieSessionView> {
		await this.requireAuthorized(session.tokenHash);
		return this.db.transaction(async () => {
			const record = await this.requireActive(session.tokenHash, true);
			if (record.created_at) {
				const expiresAt = sessionActivityExpiresAt(record.created_at, Date.now());
				if (record.expires_at < expiresAt) {
					await this.db.write((manager) =>
						manager.update(KitAdminSessionsEntity, { token_hash: session.tokenHash }, { expires_at: expiresAt }),
					);
					record.expires_at = expiresAt;
				}
			}
			return { subject: record.subject, role: "admin", session_id: session.sessionId, expires_at: record.expires_at };
		});
	}

	private async revoke(tokenHash: string) {
		await this.db.write((manager) => manager.delete(KitAdminSessionsEntity, { token_hash: tokenHash }));
		for (const controller of this.streams.get(tokenHash) ?? []) controller.abort(unauthorized());
		this.streams.delete(tokenHash);
	}

	logout(session: AuthenticatedAdminSession) {
		return this.revoke(session.tokenHash);
	}

	async bindStream(session?: AuthenticatedAdminSession): Promise<AuthStreamBinding> {
		if (!session) return expiringAuthStream();
		return watchSessionStream(
			this.streams,
			session.tokenHash,
			async () => {
				const { expires_at, authorization_expires_at } = await this.requireAuthorized(session.tokenHash);
				return authorization_expires_at < expires_at ? authorization_expires_at : expires_at;
			},
			unauthorized,
		);
	}
}
