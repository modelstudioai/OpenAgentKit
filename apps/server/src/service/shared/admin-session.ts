import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { type AdminCookieSessionView, KitError } from "@openagentkit/sdk/protocol";
import { LessThanOrEqual } from "typeorm";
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
import type { VerifiedToken } from "./oidc-auth.ts";

const tokenPrefix = "kit_admin_session_";
const tokenPattern = /^kit_admin_session_[A-Za-z0-9_-]{43}$/;
const unauthorized = () => new KitError("unauthorized", "管理员会话已失效，请重新登录");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

@Injectable()
export class AdminSessionService {
	private readonly streams = new Map<string, Set<AbortController>>();

	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
	) {}

	private configured() {
		const { oidc } = this.config;
		if (oidc.clientType !== "confidential" || !oidc.groups)
			throw new KitError("forbidden", "当前部署未启用管理员企业登录");
		return { oidc, groups: oidc.groups };
	}

	private tokenHash(token: string) {
		const { oidc, groups } = this.configured();
		return hash(JSON.stringify([oidc.issuer, oidc.clientId, oidc.audience, groups.admin, token]));
	}

	async issue(proof: VerifiedToken) {
		const { groups } = this.configured();
		if (!proof.groups?.includes(groups.admin))
			throw new KitError("forbidden", "企业账号没有管理端访问权限", {
				details: { reason: "oidc_admin_group_required" },
			});
		const now = Date.now();
		const createdAt = new Date(now).toISOString();
		if (proof.expiresAt <= createdAt) throw unauthorized();
		const expiresAt = new Date(now + KIT_SESSION_IDLE_MS).toISOString();
		const token = tokenPrefix + randomBytes(32).toString("base64url");
		const subject = oidcAdminSubject(proof.subjectKey);
		await this.db.write(async (manager) => {
			await manager.delete(KitAdminSessionsEntity, { expires_at: LessThanOrEqual(createdAt) });
			await manager.insert(KitAdminSessionsEntity, {
				token_hash: this.tokenHash(token),
				subject,
				expires_at: expiresAt,
				created_at: createdAt,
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

	async resolve(token: string | undefined): Promise<AuthenticatedAdminSession> {
		if (this.config.oidc.clientType !== "confidential" || !this.config.oidc.groups) throw unauthorized();
		if (!token || !tokenPattern.test(token)) throw unauthorized();
		const tokenHash = this.tokenHash(token);
		const record = await this.requireActive(tokenHash);
		return {
			tokenHash,
			identity: { role: "admin", subject: record.subject },
			sessionId: hash(`kit-admin-session-id:${token}`),
			expiresAt: record.expires_at,
		};
	}

	activity(session: AuthenticatedAdminSession): Promise<AdminCookieSessionView> {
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

	async logout(session: AuthenticatedAdminSession) {
		await this.db.write((manager) => manager.delete(KitAdminSessionsEntity, { token_hash: session.tokenHash }));
		for (const controller of this.streams.get(session.tokenHash) ?? []) controller.abort(unauthorized());
		this.streams.delete(session.tokenHash);
	}

	async bindStream(session?: AuthenticatedAdminSession): Promise<AuthStreamBinding> {
		if (!session) return expiringAuthStream();
		return watchSessionStream(
			this.streams,
			session.tokenHash,
			async () => (await this.requireActive(session.tokenHash)).expires_at,
			unauthorized,
		);
	}
}
