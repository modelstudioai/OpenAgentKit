import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import type { LocalToolCall } from "@openagentkit/sdk/protocol";

export const processDisplays = ["detailed", "compact"] as const;
export type ProcessDisplay = (typeof processDisplays)[number];

export function processPreference(baseUrl: string, memberId?: string) {
	const key = `kit:process-display:${JSON.stringify([baseUrl, memberId])}`;
	return {
		read(): ProcessDisplay {
			try {
				return localStorage.getItem(key) === "compact" ? "compact" : "detailed";
			} catch {
				return "detailed";
			}
		},
		write(mode: ProcessDisplay) {
			try {
				localStorage.setItem(key, mode);
			} catch {
				// 浏览器未开放存储时，仍保留当前工作区的内存选择。
			}
		},
	};
}

// 主对话的摘要只关联当前可操作的审批。子线程有自己的只读记录。
export function pendingApprovalIds(
	mode: ProcessDisplay,
	readOnly: boolean,
	approvals: readonly ChatToolApproval[],
	local?: LocalToolCall | null,
) {
	if (mode !== "compact" || readOnly) return;
	const ids = approvals
		.filter((item) => item.actionable && item.status === "pending" && !item.session_thread_id?.startsWith("sthr_"))
		.map((item) => item.call_id);
	if (local && !local.session_thread_id?.startsWith("sthr_")) ids.push(local.call_id);
	return ids;
}
