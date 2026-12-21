import { createHash } from "node:crypto";
import type { ServerConfig } from "../../config.ts";
import { KitAuthBaselineEntity } from "../../entity/tables/kit-auth-baseline.entity.ts";
import type { StoreDatabase } from "../../store/database.ts";

export function dualGroupFingerprint(oidc: ServerConfig["oidc"]) {
	if (oidc?.clientType !== "confidential" || !oidc.groups) return null;
	const { admin, user, adminRedirectUri } = oidc.groups;
	if (!admin || !user || !adminRedirectUri) return null;
	return createHash("sha256")
		.update(JSON.stringify([oidc.issuer, oidc.clientId, oidc.audience, admin, user, adminRedirectUri]))
		.digest("hex");
}

/** B 的首次启动只认 A 留存的有效配置。全新安装没有历史策略，直接跨过 A 的升级需先核对。 */
export async function loadAuthBaseline(db: StoreDatabase, config: ServerConfig): Promise<ServerConfig> {
	const row = await db.read((m) => m.findOneBy(KitAuthBaselineEntity, { scope: "deployment" }));
	const { oidc } = config;
	if (!oidc) return config;
	if (row?.policy === "unreviewed" && oidc.groups?.adminRedirectUri)
		throw new Error("缺少升级前管理准入记录，请先按 A 批次手册核对原配置");
	const legacyDualGroup = row?.policy === "legacy_dual";
	if (legacyDualGroup && row.policy_hash !== dualGroupFingerprint(oidc))
		throw new Error("存量双组配置与升级基线不符，禁止静默放宽管理端准入");
	if (oidc.groups?.adminRedirectUri && !oidc.groups.admin)
		console.warn("未设置 KIT_OIDC_ADMIN_GROUP，所有通过企业认证的用户均可在管理端自动创建管理员账号");
	return { ...config, oidc: { ...oidc, legacyDualGroup } };
}
