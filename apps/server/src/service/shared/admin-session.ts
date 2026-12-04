import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { KitError } from "@openagentkit/sdk/protocol";
import { LessThanOrEqual, MoreThan } from "typeorm";
import type { ServerConfig } from "../../config.ts";
import { KitAdminSessionsEntity } from "../../entity/tables/kit-admin-sessions.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { type AuthStreamBinding, expiringAuthStream } from "../../utils/expiring-auth-stream.ts";
import { type AuthenticatedAdminSession, oidcAdminSubject } from "../../utils/identity-types.ts";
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
		const now = new Date().toISOString();
		if (proof.expiresAt <= now) throw unauthorized();
		const token = tokenPrefix + randomBytes(32).toString("base64url");
		const subject = oidcAdminSubject(proof.subjectKey);
		await this.db.write(async (manager) => {
			await manager.delete(KitAdminSessionsEntity, { expires_at: LessThanOrEqual(now) });
			await manager.insert(KitAdminSessionsEntity, {
				token_hash: this.tokenHash(token),
				subject,
				expires_at: proof.expiresAt,
			});
		});
		return {
			token,
			view: {
				subject,
				role: "admin" as const,
				session_id: hash(`kit-admin-session-id:${token}`),
				expires_at: proof.expiresAt,
			},
		};
	}

	private active(tokenHash: string) {
		return this.db.read((manager) =>
			manager.findOneBy(KitAdminSessionsEntity, {
				token_hash: tokenHash,
				expires_at: MoreThan(new Date().toISOString()),
			}),
		);
	}

	async resolve(token: string | undefined): Promise<AuthenticatedAdminSession> {
		if (this.config.oidc.clientType !== "confidential" || !this.config.oidc.groups) throw unauthorized();
		if (!token || !tokenPattern.test(token)) throw unauthorized();
		const tokenHash = this.tokenHash(token);
		const record = await this.active(tokenHash);
		if (!record) throw unauthorized();
		return {
			tokenHash,
			identity: { role: "admin", subject: record.subject },
			sessionId: hash(`kit-admin-session-id:${token}`),
			expiresAt: record.expires_at,
		};
	}

	async logout(session: AuthenticatedAdminSession) {
		await this.db.write((manager) => manager.delete(KitAdminSessionsEntity, { token_hash: session.tokenHash }));
		for (const controller of this.streams.get(session.tokenHash) ?? []) controller.abort(unauthorized());
		this.streams.delete(session.tokenHash);
	}

	async bindStream(session?: AuthenticatedAdminSession): Promise<AuthStreamBinding> {
		if (!session) return expiringAuthStream();
		const controller = new AbortController();
		const owned = this.streams.get(session.tokenHash) ?? new Set<AbortController>();
		owned.add(controller);
		this.streams.set(session.tokenHash, owned);
		const grant = expiringAuthStream(session.expiresAt, controller);
		const assertActive = async () => {
			await grant.assertActive();
			if (!(await this.active(session.tokenHash))) throw unauthorized();
			await grant.assertActive();
		};
		const close = () => {
			grant.close();
			owned.delete(controller);
			if (!owned.size && this.streams.get(session.tokenHash) === owned) this.streams.delete(session.tokenHash);
		};
		try {
			await assertActive();
			return { signal: grant.signal, assertActive, close };
		} catch (error) {
			close();
			throw error;
		}
	}
}
