import type { Tool } from "@openagentkit/local-tools";

type Reply = { value: unknown; cancel?: () => void };
export function desktopCatalog(invoke: (kind: string, text: string, signal: AbortSignal) => Promise<Reply>): Tool[] {
	const operations = [
		[
			"task",
			"objective",
			"操作用户已授权的 Mac 电脑，按目标观察、操作并验证。返回 task_id，尚未完成时用 status 查询，不重复发起。",
		],
		["invite", "reason", "当需要用户边看边指示时邀请实时语音协作。邀请不会自动开启麦克风。"],
		["status", "task_id", "查询刚才桌面任务的状态和结果。只有 completed 表示完成。"],
		["cancel", "task_id", "用户明确要求停止时取消指定桌面任务。"],
	] as const;
	return operations.map(([kind, key, description]) => ({
		id: `skydive_${kind}`,
		kind: "mcp",
		source: "manual",
		label: `Skydive / ${kind}`,
		description,
		actions: [
			{
				spec: {
					type: "function",
					name: `kit_local_mcp_skydive_${kind}`,
					description,
					parameters: {
						type: "object",
						additionalProperties: false,
						required: [key],
						properties: { [key]: { type: "string", maxLength: 3000 } },
					},
				},
				// task 的逐任务确认或限目标的自动授权由 Skydive 主进程统一处理。
				confirmation: kind === "cancel",
				async run(args, signal) {
					const text = args[key];
					if (typeof text !== "string" || !text.trim() || text.length > 3000 || Object.keys(args).length !== 1)
						return { output: "参数无效", is_error: true };
					const { value, cancel } = await invoke(kind, text, signal);
					return { output: JSON.stringify(value), is_error: false, cancel };
				},
			},
		],
	}));
}
