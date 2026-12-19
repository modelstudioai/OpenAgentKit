import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
	KitError,
	type MemberAuthView,
	type MemberLoginRequest,
	type MemberPasswordUpdateRequest,
	MemberPasswordUpdateRequestSchema,
	type MemberRegistrationRequest,
	MemberRegistrationRequestSchema,
	type MemberView,
} from "@openagentkit/sdk/protocol";
import { In, IsNull, LessThanOrEqual } from "typeorm";
import type { ServerConfig } from "../../config.ts";
import { KitMemberSessionsEntity } from "../../entity/tables/kit-member-sessions.entity.ts";
import type { KitAccountType } from "../../entity/tables/kit-members.entity.ts";
import { KitMembersEntity } from "../../entity/tables/kit-members.entity.ts";
import { KitOidcMemberBindingsEntity } from "../../entity/tables/kit-oidc-member-bindings.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { type AuthStreamBinding, watchSessionStream } from "../../utils/expiring-auth-stream.ts";
import {
	identityForMember,
	KIT_SESSION_IDLE_MS,
	KIT_SESSION_MAX_AGE_MS,
	MEMBER_TOKEN_PREFIX,
	memberCookieSessionId,
	sessionActivityExpiresAt,
} from "../../utils/identity-types.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";

import { createRateLimiter } from "../../utils/rate-limit.ts";
import { accountVersion, requireBinding, sessionSource } from "./account-policy.ts";
import { AuditService } from "./audit.ts";
import { AuthSourceRegistry } from "./auth-sources.ts";
import { MemberDirectoryService } from "./member-directory.ts";
import { PasswordProvider } from "./password-provider.ts";

const TOKEN_PATTERN = /^kit_member_[A-Za-z0-9_-]{43}$/;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const unauthorized = () => new KitError("unauthorized", "登录状态无效或已过期，请重新登录");

export type SessionTransport = "bearer" | "cookie";

interface SessionAccess {
	transport: SessionTransport;
	passwordLogin: boolean;
	oidcIssuer?: string;
	activity?: boolean;
}

export type AuthenticatedMemberSession = Omit<KitMemberSessionsEntity, "token_hash"> & { token_hash: string };
type SessionView = MemberAuthView & { member: MemberView; expires_at: string; session_id?: string };
export interface IssuedMemberSession {
	sessionToken: string;
	absoluteExpiresAt: string;
	view: SessionView;
}

interface SessionBinding {
	subjectKey: string;
	boundAt: string;
}

function viewOf(
	token: string,
	member: MemberView,
	expiresAt: string,
	cookie: boolean,
	method: "password" | "oidc",
): SessionView {
	return {
		identity: identityForMember(member),
		login_method: method,
		member,
		expires_at: expiresAt,
		...(cookie ? { session_id: memberCookieSessionId(token) } : {}),
	};
}

@Injectable()
export class MemberAuthService {
	private readonly registrationLimiter = createRateLimiter({ rps: 1 / 30, burst: 10 });
	private readonly streams = new Map<string, Set<AbortController>>();

	constructor(
		@Inject(MemberDirectoryService) private readonly members: MemberDirectoryService,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(AuditService) private readonly audit: AuditService,
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(AuthSourceRegistry) private readonly sources: AuthSourceRegistry,
	) {}

	async bindingStatus(memberIds: string[]) {
		const registry = this.config.loginSources;
		const sources = registry?.providers.filter((p) => registry.member.sources.includes(p.id)) ?? [];
		const issuers = sources.map((p) => digest(p.client.issuer));
		if (!registry && this.config.oidc) issuers.push(digest(this.config.oidc.issuer));
		const rows = memberIds.length
			? await this.db.read((m) =>
					m.find(KitOidcMemberBindingsEntity, {
						select: { member_id: true, issuer_key: true },
						where: {
							type: "member",
							member_id: In(memberIds),
							revoked_at: IsNull(),
							...(registry || issuers.length ? { issuer_key: In(issuers) } : {}),
						},
					}),
				)
			: [];
		const active = new Map<string, Set<string>>();
		for (const row of rows) {
			if (!row.member_id) continue;
			const keys = active.get(row.member_id) ?? new Set<string>();
			keys.add(row.issuer_key);
			active.set(row.member_id, keys);
		}
		return (id: string) => {
			const keys = active.get(id);
			return {
				oidc_bound: !!keys,
				...(registry && {
					oidc_sources: sources.filter((_, i) => keys?.has(issuers[i]!)).map(({ id, label }) => ({ id, label })),
				}),
			};
		};
	}

	private async withBinding(member: MemberView) {
		const status = await this.bindingStatus([member.member_id]);
		return { ...member, ...status(member.member_id) };
	}

	async newPassword(username: string, password: string, subject: string) {
		return this.sources.password.newPassword(username, password, subject);
	}
	async lockCookie(session: AuthenticatedMemberSession) {
		if (session.transport !== "cookie") throw unauthorized();
		await accountVersion(this.db, session.member_id, "member", Number(session.authorization_version), true);
		return this.activeSession(
			session.token_hash,
			{ transport: "cookie", passwordLogin: this.config.passwordLogin, oidcIssuer: this.config.oidc?.issuer },
			true,
		);
	}

	async updatePassword(session: AuthenticatedMemberSession, request: MemberPasswordUpdateRequest) {
		if (!this.config.passwordLogin) throw new KitError("forbidden", "当前部署已关闭员工密码登录");
		const parsed = MemberPasswordUpdateRequestSchema.safeParse(request);
		if (!parsed.success) throw new KitError("invalid_request", "密码参数无效");
		const input = parsed.data;
		const member_id = session.member_id;
		const current = await this.members.findById(member_id);
		if (!current) throw unauthorized();
		if (input.action === "change") {
			const verified = await this.verifyCredentials({ username: current.username, password: input.current_password });
			if (verified.member.member_id !== member_id || verified.version !== Number(session.authorization_version))
				throw unauthorized();
		} else if (current.has_password) throw new KitError("conflict", "当前成员已设置密码");
		const username = input.action === "set" ? input.username : current.username;
		const password_hash = await this.newPassword(username, input.password, member_id);
		const { issued, hashes } = await this.db.transaction(async () => {
			const { member } = await this.lockCookie(session);
			if (!!member.has_password !== (input.action === "change")) throw new KitError("conflict", "密码状态已变更");
			const hashes = await this.db.write(async (manager) => {
				try {
					await manager.update(
						KitMembersEntity,
						{ member_id, type: "member" },
						{
							username,
							...(input.action === "set" ? { display_name: member.display_name } : {}),
							password_hash,
							updated_at: new Date().toISOString(),
							authorization_version: Number(session.authorization_version) + 1,
						},
					);
				} catch (error) {
					if (
						error instanceof Error &&
						(("code" in error && ["23505", "ER_DUP_ENTRY", "SQLITE_CONSTRAINT_UNIQUE"].includes(String(error.code))) ||
							error.message.includes("UNIQUE constraint failed: kit_members."))
					)
						throw new KitError("conflict", "用户名已被使用，请更换用户名。", {
							messageKey: "serverErrors.usernameTaken",
						});
					throw error;
				}
				const rows = await manager.find(KitMemberSessionsEntity, {
					where: { member_id },
					select: { token_hash: true },
				});
				await manager.delete(KitMemberSessionsEntity, { member_id });
				return rows.flatMap((row) => (row.token_hash ? [row.token_hash] : []));
			});
			await this.audit.append({ action: "accounts.password", subject: member_id, target: member_id });
			const updated = await this.members.findById(member_id);
			if (!updated) throw unauthorized();
			return { hashes, issued: await this.issue(updated, "cookie") };
		});
		this.closeStreams(hashes);
		return issued;
	}

	async verifyCredentials(input: MemberLoginRequest, type: KitAccountType = "member") {
		return this.sources.password.verifyCredentials(input, type);
	}
	async register(input: MemberRegistrationRequest, peer: string) {
		if (!this.config.passwordLogin || !this.config.memberRegistration)
			throw new KitError("forbidden", "当前部署未开放员工注册");
		const parsed = MemberRegistrationRequestSchema.safeParse(input);
		if (!parsed.success) throw new KitError("invalid_request", "请检查用户名、密码和确认密码");
		const limit = this.registrationLimiter.take(digest(peer));
		if (!limit.ok) PasswordProvider.failLimited(limit.retryAfterSeconds);
		const { username, password } = parsed.data;
		const hash = await this.newPassword(username, password, `register:${username}`);
		await this.db.transaction(async () => {
			const member = await this.members.createLocal({ username, display_name: username }, hash);
			await this.audit.append({ action: "members.register", target: member.member_id });
		});
	}

	async login(input: MemberLoginRequest, transport: SessionTransport = "bearer") {
		const { member, version } = await this.verifyCredentials(input);
		await this.pruneExpired();
		return this.db.transaction(() => this.issue(member, transport, undefined, version));
	}

	// 在发放事务之外清理，避免不同成员同时发放时 MySQL 的范围锁互相阻塞。
	async pruneExpired() {
		await this.db.write((manager) =>
			manager.delete(KitMemberSessionsEntity, { expires_at: LessThanOrEqual(new Date().toISOString()) }),
		);
	}

	/** 由已验证账密或已锁定企业绑定的事务调用。数据库只保存凭据摘要。 */
	async issue(
		member: MemberView,
		transport: SessionTransport,
		binding?: SessionBinding,
		version?: number,
	): Promise<IssuedMemberSession> {
		const authorization_version = await accountVersion(this.db, member.member_id, "member", version, true);
		const sessionToken = MEMBER_TOKEN_PREFIX + randomBytes(32).toString("base64url");
		const now = Date.now();
		const createdAt = new Date(now).toISOString();
		const expiresAt = new Date(now + KIT_SESSION_IDLE_MS).toISOString();
		await this.db.write((manager) =>
			manager.insert(KitMemberSessionsEntity, {
				token_hash: digest(sessionToken),
				authorization_version,
				member_id: member.member_id,
				created_at: createdAt,
				expires_at: expiresAt,
				transport,
				login_method: binding ? "oidc" : "password",
				oidc_subject_key: binding?.subjectKey ?? null,
				oidc_bound_at: binding?.boundAt ?? null,
			}),
		);
		await this.audit.append({ subject: member.member_id, action: "member.auth.login", target: member.member_id });
		return {
			sessionToken,
			absoluteExpiresAt: new Date(now + KIT_SESSION_MAX_AGE_MS).toISOString(),
			view: viewOf(
				sessionToken,
				await this.withBinding(member),
				expiresAt,
				transport === "cookie",
				binding ? "oidc" : "password",
			),
		};
	}

	async resolve(token: string, access: SessionAccess = { transport: "bearer", passwordLogin: true }) {
		if (!TOKEN_PATTERN.test(token)) throw unauthorized();
		const tokenHash = digest(token);
		const resolve = () => this.activeSession(tokenHash, access);
		const { session, member } = await (access.activity ? this.db.transaction(resolve) : resolve());
		return {
			session,
			view: viewOf(
				token,
				await this.withBinding(member),
				session.expires_at,
				access.transport === "cookie",
				session.login_method!,
			),
		};
	}

	async logout(token: string | undefined) {
		if (!token || !TOKEN_PATTERN.test(token)) return;
		const tokenHash = digest(token);
		await this.db.transaction(async () => {
			const record = await this.findSession(tokenHash, true);
			if (!record) return;
			await this.db.write((manager) => manager.delete(KitMemberSessionsEntity, { token_hash: tokenHash }));
			await this.audit.append({ subject: record.member_id, action: "member.auth.logout", target: record.member_id });
		});
		this.closeStreams([tokenHash]);
	}

	/** 调用方持有绑定行的写锁，兑换与解绑按同一行串行。 */
	async revokeBinding(memberId: string, binding: SessionBinding) {
		return this.db.write(async (manager) => {
			const where = { member_id: memberId, oidc_subject_key: binding.subjectKey, oidc_bound_at: binding.boundAt };
			const rows = await manager.find(KitMemberSessionsEntity, { where, select: { token_hash: true } });
			await manager.delete(KitMemberSessionsEntity, where);
			return rows.flatMap(({ token_hash }) => (token_hash ? [token_hash] : []));
		});
	}

	closeStreams(hashes: string[]) {
		for (const hash of hashes) {
			for (const controller of this.streams.get(hash) ?? []) controller.abort(unauthorized());
			this.streams.delete(hash);
		}
	}

	/** 同实例主动取消。其他实例逐帧复核，空闲连接也会检查数据库中的撤销和滑动到期时间。 */
	bindStream(record: AuthenticatedMemberSession): Promise<AuthStreamBinding> {
		return watchSessionStream(
			this.streams,
			record.token_hash,
			async () => (await this.activeSession(record.token_hash)).session.expires_at,
			unauthorized,
		);
	}

	private async findSession(tokenHash: string, lock = false): Promise<AuthenticatedMemberSession | null> {
		const session = await this.db.read((manager) =>
			manager.findOne(KitMemberSessionsEntity, {
				where: { token_hash: tokenHash },
				...(lock && this.db.dialect !== "sqlite" ? { lock: { mode: "pessimistic_write" as const } } : {}),
			}),
		);
		return session ? { ...session, token_hash: tokenHash } : null;
	}

	private async assertSource(session: AuthenticatedMemberSession, access?: SessionAccess) {
		if (!session.transport || (access && session.transport !== access.transport)) throw unauthorized();
		if (session.authorization_version === null) throw unauthorized();
		await accountVersion(this.db, session.member_id, "member", Number(session.authorization_version));
		if (session.login_method === "password") return;
		if (session.login_method !== "oidc" || (access && !access.oidcIssuer)) throw unauthorized();
		const client = await sessionSource(this.db, this.config, "member", session.oidc_subject_key);
		if (!client || (!this.config.loginSources && access && access.oidcIssuer !== client.issuer)) throw unauthorized();
		await requireBinding(
			this.db,
			"member",
			session.member_id,
			session.oidc_subject_key,
			session.oidc_bound_at,
			digest(client.issuer),
		);
	}

	private async activeSession(tokenHash: string, access?: SessionAccess, lock = false) {
		const session = await this.findSession(tokenHash, lock || access?.activity);
		const now = Date.now();
		if (
			!session ||
			!(Date.parse(session.expires_at) > now) ||
			!(Date.parse(session.created_at) + KIT_SESSION_MAX_AGE_MS > now)
		)
			throw unauthorized();
		await this.assertSource(session, access);
		const member = await this.members.findById(session.member_id);
		if (member?.status !== "active") throw unauthorized();
		if (access?.activity && session.login_method) {
			const expiresAt = sessionActivityExpiresAt(session.created_at, now);
			if (session.expires_at < expiresAt) {
				await this.db.write((manager) =>
					manager.update(KitMemberSessionsEntity, { token_hash: tokenHash }, { expires_at: expiresAt }),
				);
				session.expires_at = expiresAt;
			}
		}
		return { session, member };
	}
}
