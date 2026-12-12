import { createHash, randomUUID } from "node:crypto";
import { CreateMemberRequestSchema, KitError } from "@openagentkit/sdk/protocol";
import { IsNull, Not } from "typeorm";
import type { ServerConfig } from "../../config.ts";
import { KitAdminPrincipalsEntity } from "../../entity/tables/kit-admin-principals.entity.ts";
import { KitAdminSessionsEntity } from "../../entity/tables/kit-admin-sessions.entity.ts";
import { KitAuthBaselineEntity } from "../../entity/tables/kit-auth-baseline.entity.ts";
import { KitMemberSessionsEntity } from "../../entity/tables/kit-member-sessions.entity.ts";
import { KitMembersEntity } from "../../entity/tables/kit-members.entity.ts";
import type { StoreDatabase } from "../../store/database.ts";
import { hashPassword } from "../../utils/passwords.ts";
import { adminPrincipal } from "./account-policy.ts";
import { AuditService } from "./audit.ts";

function passwordFor(username: string, password: string) {
	const result = CreateMemberRequestSchema.safeParse({
		username,
		display_name: username,
		password_mode: "custom",
		password,
	});
	if (!result.success) throw new KitError("invalid_request", "用户名或密码不符合账号创建策略");
	return hashPassword(password);
}

/** 使用常驻行串行化首管初始化和最后一个管理员的停用。 */
async function lockDirectory(db: StoreDatabase) {
	const scope = "account_guard";
	await db.insertEntityIfAbsent(KitAuthBaselineEntity, { scope, policy: "standard" }, ["scope"]);
	await db.write((manager) =>
		manager.findOneOrFail(KitAuthBaselineEntity, {
			where: { scope },
			...(db.dialect !== "sqlite" ? { lock: { mode: "pessimistic_write" as const } } : {}),
		}),
	);
}
export async function hasPasswordAdmin(db: StoreDatabase, exclude?: string) {
	return db.read(async (m) => {
		const query = m
			.createQueryBuilder(KitMembersEntity, "a")
			.innerJoin(KitAdminPrincipalsEntity, "p", "p.member_id = a.member_id")
			.where({ type: "admin", status: "active", password_hash: Not(IsNull()) });
		if (exclude) query.andWhere("a.member_id <> :exclude", { exclude });
		return query.getExists();
	});
}

export async function initializeAdmin(db: StoreDatabase, config: ServerConfig, username: string, password: string) {
	if (!config.adminPasswordLogin) throw new KitError("forbidden", "未开启管理端密码登录");
	const normalized = username.trim().toLowerCase();
	const password_hash = await passwordFor(normalized, password);
	return db.transaction(async () => {
		await lockDirectory(db);
		if (await db.read((m) => m.existsBy(KitMembersEntity, { type: "admin" })))
			throw new KitError("conflict", "已有管理员，初始化不可覆盖，请按账号 ID 进行恢复");
		const member_id = `member_${randomUUID()}`;
		const now = new Date().toISOString();
		await db.write((m) =>
			m.insert(KitMembersEntity, {
				member_id,
				type: "admin",
				username: normalized,
				display_name: normalized,
				auth_type: "local",
				password_hash,
				status: "active",
				created_at: now,
				updated_at: now,
			}),
		);
		const subject = await adminPrincipal(
			db,
			member_id,
			`admin:kit:${createHash("sha256").update(member_id).digest("hex")}`,
		);
		await new AuditService(db).append({ subject: "operator:local", action: "accounts.initialize", target: member_id });
		return { member_id, subject };
	});
}

export type AccountOperation = "reset" | "disable" | "enable";
/** 仅由持有部署机数据库权限的运维入口调用。变更后旧会话无法恢复，启用也不复活会话。 */
export async function maintainAccount(
	db: StoreDatabase,
	config: ServerConfig,
	id: string,
	action: AccountOperation,
	password?: string,
) {
	return db.transaction(async () => {
		await lockDirectory(db);
		const account = await db.write((m) =>
			m.findOne(KitMembersEntity, {
				where: { member_id: id },
				select: { member_id: true, type: true, username: true, status: true, authorization_version: true },
				...(db.dialect !== "sqlite" ? { lock: { mode: "pessimistic_write" as const } } : {}),
			}),
		);
		if (!account) throw new KitError("not_found", "未找到目标账号");
		if (account.type === "admin") {
			await adminPrincipal(db, id);
			if (action === "disable" && !(config.adminPasswordLogin && (await hasPasswordAdmin(db, id))))
				throw new KitError("conflict", "缺少另一名可本地登录的管理员，拒绝停用");
		}
		const change =
			action === "reset"
				? { password_hash: await passwordFor(account.username, password ?? ""), auth_type: "local" }
				: { status: action === "disable" ? "disabled" : "active" };
		await db.write(async (m) => {
			await m.update(
				KitMembersEntity,
				{ member_id: id },
				{
					...change,
					authorization_version: Number(account.authorization_version) + 1,
					updated_at: new Date().toISOString(),
				},
			);
			if (account.type === "admin") await m.delete(KitAdminSessionsEntity, { member_id: id });
			else await m.delete(KitMemberSessionsEntity, { member_id: id });
		});
		await new AuditService(db).append({ subject: "operator:local", action: `accounts.${action}`, target: id });
	});
}
