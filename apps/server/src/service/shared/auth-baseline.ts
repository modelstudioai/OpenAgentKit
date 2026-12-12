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

/** 只在旧配置语义仍生效的兼容版本采集，混用配置的实例不得覆盖首份记录。 */
export async function captureAuthBaseline(db: StoreDatabase, config: ServerConfig) {
	const fingerprint = dualGroupFingerprint(config.oidc);
	const input: KitAuthBaselineEntity = {
		scope: "deployment",
		policy: fingerprint ? "legacy_dual" : "standard",
		policy_hash: fingerprint,
	};
	await db.insertEntityIfAbsent(KitAuthBaselineEntity, input, ["scope"]);
	const row = await db.read((m) => m.findOneByOrFail(KitAuthBaselineEntity, { scope: input.scope }));
	if (row.policy !== input.policy || row.policy_hash !== fingerprint)
		throw new Error("升级基线与原部署配置不一致，请核对管理回调及分组后再继续");
}
