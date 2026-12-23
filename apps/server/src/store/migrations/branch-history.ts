import type { Migration } from "../metadata/model.ts";

// 两支从 034 分叉。主线变更草稿、目录和用量，原登录迁移只修改成员及 OIDC 表。
const priorLoginIds = new Map<string, string>([
	["035_oidc_member_onboarding", "039_oidc_member_onboarding"],
	["036_member_cookie_sessions", "040_member_cookie_sessions"],
	["037_update_kit_oidc_login_flows_149cd0ec", "041_update_kit_oidc_login_flows_149cd0ec"],
]);

// 用量分支从 049 分叉。主线 050 只新增会话副本字段和任务表，用量两步的三库 DDL 不变。
const priorUsageIds = new Map<string, string>([
	["050_usage_event_accounting", "051_usage_event_accounting"],
	["051_usage_duration_segments", "052_usage_duration_segments"],
]);

/** 只在内存中映射已执行的等价版本。数据库保留原始记录，缺少的主线步骤照常执行。 */
export function normalizeBranchHistory(raw: Set<string>, known: Set<string>) {
	const applied = new Set(raw);
	const inherited = new Set<string>();
	for (const [label, base, ids] of [
		["登录", "034_oidc_member_auth", priorLoginIds],
		["用量", "049_auth_credential_cleanup", priorUsageIds],
	] as const) {
		let missing = false;
		for (const [priorId, currentId] of ids) {
			if (!raw.has(priorId) || !known.has(currentId)) {
				missing = true;
				continue;
			}
			if (!raw.has(base) || missing || raw.has(currentId))
				throw new Error(`数据库旧${label}迁移记录不连续或重复：${priorId}`);
			applied.delete(priorId);
			applied.add(currentId);
			inherited.add(currentId);
		}
	}
	return { applied, inherited };
}

/** 用已改编号的等价步骤恢复尚未完成的原分支 MySQL 迁移。 */
function priorVersions(versions: Migration[], firstMainId: string, ids: Map<string, string>): Migration[] {
	const start = versions.findIndex(({ id }) => id === firstMainId);
	if (start < 0) return [];
	const branch = [...ids].flatMap(([priorId, currentId]) => {
		const current = versions.find(({ id }) => id === currentId);
		return current ? [{ ...current, id: priorId }] : [];
	});
	return [...versions.slice(0, start), ...branch];
}

export function priorLoginVersions(versions: Migration[]) {
	return priorVersions(versions, "035_release_uncertain_drafts", priorLoginIds);
}

export function priorUsageVersions(versions: Migration[]) {
	return priorVersions(versions, "050_session_message_replicas", priorUsageIds);
}
