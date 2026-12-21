import { createHash } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";
import { IsNull } from "typeorm";
import { KitAdminPrincipalsEntity } from "../../entity/tables/kit-admin-principals.entity.ts";
import { type KitAccountType, KitMembersEntity } from "../../entity/tables/kit-members.entity.ts";
import { KitOidcMemberBindingsEntity } from "../../entity/tables/kit-oidc-member-bindings.entity.ts";
import type { StoreDatabase } from "../../store/database.ts";

const invalid = () => new KitError("unauthorized", "账号或登录凭据已失效，请重新登录");

/** 签发时锁住账号，与停用、重置和凭据变更串行。版本从不返回浏览器。 */
export async function accountVersion(
	db: StoreDatabase,
	memberId: string,
	type: KitAccountType,
	expected?: number | null,
	lock = false,
) {
	const account = await db.read((manager) =>
		manager.findOne(KitMembersEntity, {
			where: { member_id: memberId, type },
			select: { status: true, authorization_version: true },
			...(lock && db.dialect !== "sqlite" ? { lock: { mode: "pessimistic_write" as const } } : {}),
		}),
	);
	if (account?.status !== "active" || (expected !== undefined && Number(account.authorization_version) !== expected))
		throw invalid();
	return Number(account.authorization_version);
}

export async function requireBinding(
	db: StoreDatabase,
	type: KitAccountType,
	memberId: string,
	subjectKey: string | null,
	boundAt: string | null,
	issuerKey?: string,
) {
	if (!subjectKey || !boundAt) throw invalid();
	const current = await db.read((manager) =>
		manager.existsBy(KitOidcMemberBindingsEntity, {
			type,
			member_id: memberId,
			subject_key: subjectKey,
			bound_at: boundAt,
			revoked_at: IsNull(),
			...(issuerKey ? { issuer_key: issuerKey } : {}),
		}),
	);
	if (!current) throw invalid();
}

/** 只有受控初始化和新企业身份能够建立主体，用户名、邮箱都不是归属依据。 */
export async function adminPrincipal(db: StoreDatabase, memberId: string, initial?: string) {
	const existing = await db.read((m) => m.findOneBy(KitAdminPrincipalsEntity, { member_id: memberId }));
	if (existing) return existing.subject;
	if (!initial) throw invalid();
	const inserted = await db.insertEntityIfAbsent(KitAdminPrincipalsEntity, {
		member_id: memberId,
		type: "admin",
		subject: initial,
	});
	if (!inserted) throw new KitError("conflict", "管理员主体已占用，需要核对资源归属");
	return initial;
}

export async function sessionSource(
	db: StoreDatabase,
	config: import("../../config.ts").ServerConfig,
	type: KitAccountType,
	subject: string | null,
) {
	const entries = config.loginSources;
	if (!entries || !subject) return config.oidc;
	const binding = await db.read((m) => m.findOneBy(KitOidcMemberBindingsEntity, { type, subject_key: subject }));
	return entries.providers.find(
		(p) =>
			entries[type].sources.includes(p.id) &&
			createHash("sha256").update(p.client.issuer).digest("hex") === binding?.issuer_key,
	)?.client;
}
