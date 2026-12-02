import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
	KitError,
	type MemberAuthView,
	type MemberLoginRequest,
	MemberLoginRequestSchema,
	type MemberView,
} from "@openagentkit/sdk/protocol";
import { LessThanOrEqual } from "typeorm";
import { KitMemberSessionsEntity } from "../../entity/tables/kit-member-sessions.entity.ts";
import { KitOidcMemberBindingsEntity } from "../../entity/tables/kit-oidc-member-bindings.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import type { AuthStreamBinding } from "../../utils/expiring-auth-stream.ts";
import {
	identityForMember,
	MEMBER_SESSION_MAX_AGE_MS,
	MEMBER_SESSION_TTL_MS,
	MEMBER_TOKEN_PREFIX,
	memberCookieSessionId,
} from "../../utils/identity-types.ts";
import { verifyPassword } from "../../utils/passwords.ts";
import { createRateLimiter } from "../../utils/rate-limit.ts";
import { AuditService } from "./audit.ts";
import { MemberDirectoryService } from "./member-directory.ts";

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

function viewOf(token: string, member: MemberView, expiresAt: string, cookie: boolean): SessionView {
	return {
		identity: identityForMember(member),
		member,
		expires_at: expiresAt,
		...(cookie ? { session_id: memberCookieSessionId(token) } : {}),
	};
}

@Injectable()
export class MemberAuthService {
	private readonly accountLimiter = createRateLimiter({ rps: 1 / 60, burst: 10 });
	private readonly globalLimiter = createRateLimiter({ rps: 5, burst: 50 });
	private readonly streams = new Map<string, Set<AbortController>>();
	private checkingPasswords = 0;

	constructor(
		@Inject(MemberDirectoryService) private readonly members: MemberDirectoryService,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(AuditService) private readonly audit: AuditService,
	) {}

	async verifyCredentials(input: MemberLoginRequest) {
		const parsed = MemberLoginRequestSchema.safeParse(input);
		if (!parsed.success) throw new KitError("invalid_request", "请输入有效的用户名和密码");
		const { username, password } = parsed.data;
		const global = this.globalLimiter.take("login");
		if (!global.ok) this.failLimited(global.retryAfterSeconds);
		const account = this.accountLimiter.take(digest(username));
		if (!account.ok) this.failLimited(account.retryAfterSeconds);
		// 未鉴权入口不能无限排队消耗 scrypt 线程池和内存；匿名 cookie 不参与此限流。
		if (this.checkingPasswords >= 4) this.failLimited(1);
		this.checkingPasswords += 1;
		let credential: Awaited<ReturnType<MemberDirectoryService["findCredentials"]>>;
		let valid: boolean;
		try {
			credential = await this.members.findCredentials(username);
			valid = await verifyPassword(password, credential?.passwordHash);
		} finally {
			this.checkingPasswords -= 1;
		}
		if (!valid || !credential || credential.member.status !== "active") {
			throw new KitError("unauthorized", "用户名或密码错误", {
				messageKey: "serverErrors.invalidCredentials",
			});
		}
		return credential.member;
	}

	async login(input: MemberLoginRequest, transport: SessionTransport = "bearer") {
		const member = await this.verifyCredentials(input);
		await this.pruneExpired();
		return this.db.transaction(() => this.issue(member, transport));
	}

	// 在发放事务之外清理，避免不同成员同时发放时 MySQL 的范围锁互相阻塞。
	async pruneExpired() {
		await this.db.write((manager) =>
			manager.delete(KitMemberSessionsEntity, { expires_at: LessThanOrEqual(new Date().toISOString()) }),
		);
	}

	/** 由已验证账密或已锁定企业绑定的事务调用。数据库只保存凭据摘要。 */
	async issue(member: MemberView, transport: SessionTransport, binding?: SessionBinding): Promise<IssuedMemberSession> {
		const sessionToken = MEMBER_TOKEN_PREFIX + randomBytes(32).toString("base64url");
		const now = Date.now();
		const createdAt = new Date(now).toISOString();
		const expiresAt = new Date(now + MEMBER_SESSION_TTL_MS).toISOString();
		await this.db.write((manager) =>
			manager.insert(KitMemberSessionsEntity, {
				token_hash: digest(sessionToken),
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
			absoluteExpiresAt: new Date(now + MEMBER_SESSION_MAX_AGE_MS).toISOString(),
			view: viewOf(sessionToken, member, expiresAt, transport === "cookie"),
		};
	}

	async resolve(token: string, access: SessionAccess = { transport: "bearer", passwordLogin: true }) {
		if (!TOKEN_PATTERN.test(token)) throw unauthorized();
		const tokenHash = digest(token);
		const resolve = () => this.activeSession(tokenHash, access);
		const { session, member } = await (access.activity ? this.db.transaction(resolve) : resolve());
		return { session, view: viewOf(token, member, session.expires_at, access.transport === "cookie") };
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
	async bindStream(record: AuthenticatedMemberSession): Promise<AuthStreamBinding> {
		const controller = new AbortController();
		const owned = this.streams.get(record.token_hash) ?? new Set<AbortController>();
		owned.add(controller);
		this.streams.set(record.token_hash, owned);
		let closed = false;
		let timer: ReturnType<typeof setTimeout>;
		const check = async () => {
			controller.signal.throwIfAborted();
			const { session } = await this.activeSession(record.token_hash);
			controller.signal.throwIfAborted();
			return session.expires_at;
		};
		const schedule = (expiresAt: string) => {
			if (closed || controller.signal.aborted) return;
			timer = setTimeout(
				() => {
					void check().then(schedule, () => controller.abort(unauthorized()));
				},
				Math.min(30_000, Math.max(0, Date.parse(expiresAt) - Date.now())),
			);
			timer.unref();
		};
		const close = () => {
			closed = true;
			clearTimeout(timer);
			owned.delete(controller);
			if (!owned.size && this.streams.get(record.token_hash) === owned) this.streams.delete(record.token_hash);
		};
		try {
			schedule(await check());
			return {
				signal: controller.signal,
				assertActive: async () => {
					await check();
				},
				close,
			};
		} catch (error) {
			close();
			throw error;
		}
	}

	private failLimited(seconds: number): never {
		throw new KitError("rate_limited", "登录尝试过于频繁，请稍后重试", {
			retryable: true,
			details: { retry_after: seconds },
		});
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
		if (access && (session.transport ?? "bearer") !== access.transport) throw unauthorized();
		if (session.login_method === "oidc") {
			const { oidc_subject_key, oidc_bound_at } = session;
			if (!oidc_subject_key || !oidc_bound_at || (access && !access.oidcIssuer)) throw unauthorized();
			const bound = await this.db.read((manager) =>
				manager.existsBy(KitOidcMemberBindingsEntity, {
					subject_key: oidc_subject_key,
					member_id: session.member_id,
					bound_at: oidc_bound_at,
					...(access?.oidcIssuer ? { issuer_key: digest(access.oidcIssuer) } : {}),
				}),
			);
			if (!bound) throw unauthorized();
		} else if (access && !access.passwordLogin) throw unauthorized();
	}

	private async activeSession(tokenHash: string, access?: SessionAccess) {
		const session = await this.findSession(tokenHash, access?.activity);
		const now = Date.now();
		if (!session || Date.parse(session.expires_at) <= now) throw unauthorized();
		await this.assertSource(session, access);
		const member = await this.members.findById(session.member_id);
		if (member?.status !== "active") throw unauthorized();
		if (access?.activity && session.login_method) {
			const absolute = Date.parse(session.created_at) + MEMBER_SESSION_MAX_AGE_MS;
			const expiresAt = new Date(Math.min(absolute, now + MEMBER_SESSION_TTL_MS)).toISOString();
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
