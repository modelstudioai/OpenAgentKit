import type { Migration } from "../metadata/model.ts";

// 两支从 034 分叉。主线变更草稿、目录和用量，原登录迁移只修改成员及 OIDC 表。
const priorLoginIds = new Map<string, string>([
	["035_oidc_member_onboarding", "039_oidc_member_onboarding"],
	["036_member_cookie_sessions", "040_member_cookie_sessions"],
	["037_update_kit_oidc_login_flows_149cd0ec", "041_update_kit_oidc_login_flows_149cd0ec"],
]);

export function normalizeLoginHistory(raw: Set<string>, known: Set<string>) {
	const applied = new Set(raw);
	const inherited = new Set<string>();
	const previousDraft = "035_update_kit_workstation_drafts_bd4fcdfa";
	const currentDraft = "047_update_kit_workstation_drafts";
	if (raw.has(previousDraft) && known.has(currentDraft)) {
		if (!raw.has("034_oidc_member_auth") || raw.has(currentDraft)) throw new Error("个人草稿迁移缺失或重复");
		applied.delete(previousDraft);
		applied.add(currentDraft);
		inherited.add(currentDraft);
	}
	let missingPriorId: string | undefined;
	for (const [priorId, currentId] of priorLoginIds) {
		if (!raw.has(priorId) || !known.has(currentId)) {
			missingPriorId ??= priorId;
			continue;
		}
		if (!raw.has("034_oidc_member_auth") || missingPriorId || raw.has(currentId))
			throw new Error(`数据库旧登录迁移记录不连续或重复：${priorId}`);
		applied.delete(priorId);
		applied.add(currentId);
		inherited.add(currentId);
	}
	return { applied, inherited };
}

/** 用已改编号的等价步骤恢复尚未完成的原分支 MySQL 迁移。 */
export function priorLoginVersions(versions: Migration[]): Migration[] {
	const start = versions.findIndex(({ id }) => id === "035_release_uncertain_drafts");
	if (start < 0) return [];
	const login = [...priorLoginIds].flatMap(([priorId, currentId]) => {
		const current = versions.find(({ id }) => id === currentId);
		return current ? [{ ...current, id: priorId }] : [];
	});
	return [...versions.slice(0, start), ...login];
}
