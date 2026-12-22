import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { type AdminCookieSessionView, KitError } from "@openagentkit/sdk/protocol";
import { LessThan, LessThanOrEqual, MoreThan } from "typeorm";
import type { ServerConfig } from "../../config.ts";
import { KitAdminSessionsEntity } from "../../entity/tables/kit-admin-sessions.entity.ts";
import type { KitOidcMemberBindingsEntity } from "../../entity/tables/kit-oidc-member-bindings.entity.ts";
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
import { defaultSource } from "../../utils/login-source.ts";
import { accountVersion, adminPrincipal, requireBinding, sessionSource } from "./account-policy.ts";
import { AuditService } from "./audit.ts";
import { LoginPolicy } from "./login-policy.ts";
import { OidcAdminAuthorizationService } from "./oidc-admin-authorization.ts";
import type { VerifiedToken } from "./oidc-auth.ts";

interface AdminLoginAuthorization {
	sourceId?: string;
	subject: string;
	keycloakSub: string;
	proofExpiresAt: string;
	authorizationExpiresAt: string | null;
	subjectKey: string;
}

type AuthorizedSessionRecord = KitAdminSessionsEntity & {
	keycloak_sub: string;
	authorization_expires_at: string;
};

const tokenPrefix = "kit_admin_session_";
const tokenPattern = /^kit_admin_session_[A-Za-z0-9_-]{43}$/;
const unauthorized = () => new KitError("unauthorized", "管理员会话已失效，请重新登录");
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

	private configured(oidc = defaultSource(this.config, "admin")) {
		if (!oidc?.groups?.adminRedirectUri) throw new KitError("forbidden", "当前部署未启用管理员企业登录");
		return oidc;
	}

	private tokenHash(token: string) {
		return hash(`kit-admin-session:${token}`);
	}

	async authorizeLogin(
		proof: VerifiedToken,
		client = defaultSource(this.config, "admin"),
	): Promise<AdminLoginAuthorization> {
		const oidc = this.configured(client);
		LoginPolicy.admin.requireGroup(oidc, proof);
		if (!(Date.parse(proof.expiresAt) > Date.now())) throw unauthorized();
		const authorizationExpiresAt = oidc.legacyDualGroup ? await this.authorization.verify(proof.subject) : null;
		if (oidc.legacyDualGroup && !authorizationExpiresAt) throw LoginPolicy.groupRequired();
		return {
			subject: oidcAdminSubject(proof.subjectKey),
			sourceId: this.config.loginSources?.providers.find((s) => s.client === oidc)?.id,
			subjectKey: proof.subjectKey,
			keycloakSub: proof.subject,
			proofExpiresAt: proof.expiresAt,
			authorizationExpiresAt: authorizationExpiresAt ?? null,
		};
	}

	async issue(authorization: AdminLoginAuthorization, binding: KitOidcMemberBindingsEntity) {
		const now = new Date().toISOString();
		if (
			authorization.proofExpiresAt <= now ||
			(authorization.authorizationExpiresAt && authorization.authorizationExpiresAt <= now) ||
			!binding.member_id ||
			binding.type !== "admin" ||
			binding.subject_key !== authorization.subjectKey ||
			binding.revoked_at
		)
			throw unauthorized();
		return this.createSession(binding.member_id, undefined, { authorization, binding });
	}

	issuePassword(memberId: string, version: number) {
		LoginPolicy.admin.requirePassword(this.config);
		return this.db.transaction(() => this.createSession(memberId, version));
	}

	private async createSession(
		memberId: string,
		version?: number,
		enterprise?: { authorization: AdminLoginAuthorization; binding: KitOidcMemberBindingsEntity },
	) {
		const authorization_version = await accountVersion(this.db, memberId, "admin", version, true);
		// 首次建号时已经确立主体。旧账号缺少唯一归属时不得凭本次登录擅自认领。
		const subject = await adminPrincipal(this.db, memberId);
		const now = Date.now();
		const createdAt = new Date(now).toISOString();
		const expiresAt = new Date(now + KIT_SESSION_IDLE_MS).toISOString();
		const token = tokenPrefix + randomBytes(32).toString("base64url");
		const login_method = enterprise ? ("oidc" as const) : ("password" as const);
		await this.db.write(async (manager) => {
			await manager.delete(KitAdminSessionsEntity, { expires_at: LessThanOrEqual(createdAt) });
			await manager.insert(KitAdminSessionsEntity, {
				token_hash: this.tokenHash(token),
				member_id: memberId,
				subject,
				login_method,
				authorization_version,
				created_at: createdAt,
				expires_at: expiresAt,
				keycloak_sub: enterprise?.authorization.keycloakSub ?? null,
				authorization_expires_at: enterprise?.authorization.authorizationExpiresAt ?? null,
				oidc_subject_key: enterprise?.binding.subject_key ?? null,
				oidc_bound_at: enterprise?.binding.bound_at ?? null,
			});
		});
		await new AuditService(this.db).append({
			subject,
			action: "accounts.login",
			target: memberId,
			detail: { login_method, source: enterprise?.authorization.sourceId },
		});
		return {
			token,
			absoluteExpiresAt: new Date(now + KIT_SESSION_MAX_AGE_MS).toISOString(),
			view: {
				subject,
				role: "admin" as const,
				member_id: memberId,
				login_method,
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
		if (
			!record?.member_id ||
			!record.login_method ||
			record.authorization_version === null ||
			!(Date.parse(record.expires_at) > Date.now()) ||
			!record.created_at ||
			!(Date.parse(record.created_at) + KIT_SESSION_MAX_AGE_MS > Date.now())
		)
			throw unauthorized();
		const id = record.member_id;
		await accountVersion(this.db, id, "admin", Number(record.authorization_version));
		if ((await adminPrincipal(this.db, id)) !== record.subject) throw unauthorized();
		if (record.login_method === "oidc") {
			const oidc = await sessionSource(this.db, this.config, "admin", record.oidc_subject_key);
			if (!oidc?.groups?.adminRedirectUri) throw unauthorized();
			await requireBinding(this.db, "admin", id, record.oidc_subject_key, record.oidc_bound_at, hash(oidc.issuer));
		} else if (record.login_method !== "password") throw unauthorized();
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
		const active = await this.requireActive(tokenHash);
		if (active.login_method === "password" || !this.config.oidc?.legacyDualGroup) return active;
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
		const oidc = defaultSource(this.config, "admin");
		if (!token || !tokenPattern.test(token)) throw unauthorized();
		let tokenHash = this.tokenHash(token);
		if (
			oidc?.legacyDualGroup &&
			oidc.groups?.admin &&
			!(await this.db.read((m) => m.existsBy(KitAdminSessionsEntity, { token_hash: tokenHash })))
		) {
			tokenHash = hash(JSON.stringify([oidc.issuer, oidc.clientId, oidc.audience, oidc.groups.admin, token]));
		}
		const record = await (purpose === "logout" ? this.requireActive(tokenHash) : this.requireAuthorized(tokenHash));
		return {
			tokenHash,
			authenticatedAt: record.created_at!,
			identity: { role: "admin", subject: record.subject },
			keycloakSub: record.keycloak_sub,
			memberId: record.member_id!,
			loginMethod: record.login_method!,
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
			return {
				subject: record.subject,
				role: "admin",
				member_id: session.memberId,
				login_method: session.loginMethod,
				session_id: session.sessionId,
				expires_at: record.expires_at,
			};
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
				return authorization_expires_at && authorization_expires_at < expires_at
					? authorization_expires_at
					: expires_at;
			},
			unauthorized,
		);
	}
}
