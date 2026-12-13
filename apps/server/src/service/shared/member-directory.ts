import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { KitError, type MembersPage, type MembersQuery, type MemberView } from "@openagentkit/sdk/protocol";
import { type KitAccountType, KitMembersEntity } from "../../entity/tables/kit-members.entity.ts";
import { StoreDatabase } from "../../store/database.ts";
import { likePattern } from "../../store/sql.ts";

type MemberRow = Omit<MemberView, "email" | "auth_type"> & { email: string | null; auth_type: "local" | "oidc" | null };
interface Cursor {
	created_at: string;
	member_id: string;
	search: string;
}

const MEMBER_COLUMNS = {
	member_id: true,
	username: true,
	display_name: true,
	email: true,
	auth_type: true,
	status: true,
	created_at: true,
	updated_at: true,
} as const;

const enterpriseMember = "企业成员";

function oidcNames(
	type: KitAccountType,
	profile: { preferredUsername?: string; displayName?: string },
	local?: string,
) {
	if (type === "member") return { username: local, displayName: profile.displayName ?? local ?? enterpriseMember };
	const preferred = profile.preferredUsername?.trim().toLowerCase();
	const username = preferred && /^[a-z0-9][a-z0-9_.-]{2,31}$/.test(preferred) ? preferred : undefined;
	return { username, displayName: profile.displayName };
}

function toView(row: MemberRow): MemberView {
	const { email, auth_type, ...member } = row;
	// 旧版无密码成员缺少姓名时会把内部用户名存为显示名。
	if (auth_type === "oidc" && member.display_name === member.username) member.display_name = enterpriseMember;
	return { ...member, ...(auth_type ? { auth_type } : {}), ...(email ? { email } : {}) };
}

function readCursor(token: string | undefined, search: string): Cursor | undefined {
	if (!token) return undefined;
	try {
		const cursor: unknown = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
		if (
			cursor &&
			typeof cursor === "object" &&
			"created_at" in cursor &&
			typeof cursor.created_at === "string" &&
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cursor.created_at) &&
			"member_id" in cursor &&
			typeof cursor.member_id === "string" &&
			/^member_[0-9a-f-]{36}$/.test(cursor.member_id) &&
			"search" in cursor &&
			cursor.search === search
		) {
			return { created_at: cursor.created_at, member_id: cursor.member_id, search };
		}
	} catch {
		// 不回显游标原文；它可能来自不可信输入。
	}
	throw new KitError("invalid_request", "成员分页游标无效或与搜索条件不匹配，请重新查询");
}

/** 成员目录与本地密码派生值；所有查询显式选择展示列，密码字段不进入视图。 */
@Injectable()
export class MemberDirectoryService {
	constructor(@Inject(StoreDatabase) private readonly db: StoreDatabase) {}

	/** 由调用方在本地建号事务中调用。只投影允许的员工字段，唯一性由数据库保证。 */
	async createLocal(
		{ username, display_name, email }: Pick<MemberView, "username" | "display_name" | "email">,
		passwordHash: string,
	) {
		const now = new Date().toISOString();
		const member = {
			member_id: `member_${randomUUID()}`,
			username,
			display_name,
			...(email ? { email } : {}),
			auth_type: "local" as const,
			status: "active" as const,
			created_at: now,
			updated_at: now,
		};
		const inserted = await this.db.insertEntityIfAbsent(
			KitMembersEntity,
			{ ...member, type: "member", email: member.email ?? null, password_hash: passwordHash },
			["type", "username"],
		);
		if (!inserted) throw new KitError("conflict", "用户名已存在，请使用其他用户名");
		return { ...member, has_password: true };
	}

	async createOidc(
		profile: { preferredUsername?: string; displayName?: string; email?: string },
		type: KitAccountType,
		local?: { username: string; passwordHash: string },
	): Promise<MemberView> {
		const names = oidcNames(type, profile, local?.username);
		let username = names.username;
		const now = new Date().toISOString();
		for (;;) {
			username ??= `kc-${randomUUID().replaceAll("-", "").slice(0, 28)}`;
			const member: MemberView = {
				member_id: `member_${randomUUID()}`,
				username,
				display_name: names.displayName ?? username,
				...(profile.email ? { email: profile.email } : {}),
				auth_type: local ? "local" : "oidc",
				status: "active",
				created_at: now,
				updated_at: now,
			};
			if (
				await this.db.insertEntityIfAbsent(
					KitMembersEntity,
					{ ...member, type, email: member.email ?? null, password_hash: local?.passwordHash ?? null },
					["type", "username"],
				)
			)
				return { ...member, has_password: !!local };
			if (local)
				throw new KitError("conflict", "用户名已被使用，请更换用户名，或返回选择「关联已有账号」并验证原密码。", {
					messageKey: "serverErrors.onboardingUsernameTaken",
				});
			// 冲突时分配独立账号，避免把业务数据归给同名用户。
			username = undefined;
		}
	}

	async findById(memberId: string): Promise<MemberView | null> {
		const row = (await this.db.read((manager) =>
			manager.findOne(KitMembersEntity, {
				where: { member_id: memberId, type: "member" },
				select: MEMBER_COLUMNS,
			}),
		)) as MemberRow | null;
		return row ? { ...toView(row), has_password: await this.hasPassword(memberId) } : null;
	}

	async hasPassword(memberId: string) {
		return this.db.read((manager) =>
			manager
				.createQueryBuilder(KitMembersEntity, "m")
				.where({ member_id: memberId, type: "member" })
				.andWhere("m.password_hash IS NOT NULL")
				.getExists(),
		);
	}

	/** 仅供服务端密码验证使用；此返回值不可用于 API 或审计。 */
	async findCredentials(
		username: string,
		type: KitAccountType = "member",
	): Promise<{ member: MemberView; passwordHash: string; version: number } | null> {
		const row = (await this.db.read((manager) =>
			manager.findOne(KitMembersEntity, {
				where: { username, type },
				select: { ...MEMBER_COLUMNS, password_hash: true, authorization_version: true },
			}),
		)) as (MemberRow & { password_hash: string | null; authorization_version: number }) | null;
		if (!row?.password_hash) return null;
		const { password_hash: passwordHash, authorization_version, ...view } = row;
		return { member: { ...toView(view), has_password: true }, passwordHash, version: Number(authorization_version) };
	}

	async list(options: MembersQuery): Promise<MembersPage> {
		const search = (options.search ?? "").toLowerCase();
		const cursor = readCursor(options.page_token, search);
		// LIKE 的通配符按字面搜索，避免用户名中的下划线匹配其他成员。
		const pattern = likePattern(search);
		const rows = await this.db.read(async (manager) => {
			const query = manager
				.createQueryBuilder(KitMembersEntity, "member")
				.select(Object.keys(MEMBER_COLUMNS).map((column) => `member.${column}`))
				.where({ type: "member" })
				.andWhere(
					"(LOWER(member.username) LIKE LOWER(:pattern) ESCAPE '!' OR LOWER(member.display_name) LIKE LOWER(:pattern) ESCAPE '!')",
					{ pattern },
				);
			if (cursor)
				query.andWhere("(member.created_at < :at OR (member.created_at = :at AND member.member_id < :id))", {
					at: cursor.created_at,
					id: cursor.member_id,
				});
			const { raw, entities } = await query
				.addSelect("CASE WHEN member.password_hash IS NULL THEN 0 ELSE 1 END", "has_password")
				.orderBy("member.created_at", "DESC")
				.addOrderBy("member.member_id", "DESC")
				.take(options.limit + 1)
				.getRawAndEntities<{ has_password: number | string }>();
			return entities.map((row, index) => ({
				...toView(row as MemberRow),
				has_password: Number(raw[index]?.has_password) === 1,
			}));
		});
		const data = rows.slice(0, options.limit);
		const last = data.at(-1);
		return {
			data,
			...(rows.length > options.limit && last
				? {
						next_page_token: Buffer.from(
							JSON.stringify({ created_at: last.created_at, member_id: last.member_id, search }),
						).toString("base64url"),
					}
				: {}),
		};
	}
}
