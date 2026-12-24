import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { action, failure, LocalError, type Tool, toolName } from "./tools.js";

export const freefallMode = z.enum(["dry-run", "guide", "background"]);
type Mode = z.infer<typeof freefallMode>;

const requiredTools = ["freefall_run_task", "freefall_task_status", "freefall_stop"];
const task = z.object({ task_id: z.number().int().positive() });
const status = task.extend({
	state: z.enum(["queued", "active", "done", "stopped"]),
	outcome: z.enum(["completed", "needs_input", "stopped"]).nullable(),
	notes: z.array(z.string()),
});

export async function freefallTool(
	client: Client,
	server: string,
	mode: Mode | "drive",
	signal: AbortSignal,
	taskPrefix = "",
): Promise<Tool> {
	const found = await client.listTools(undefined, { signal, timeout: 10000 });
	if (!requiredTools.every((name) => found.tools.some((tool) => tool.name === name))) {
		throw new LocalError("当前 Freefall MCP 缺少任务、状态或停止接口。");
	}

	async function call(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
		const reply = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 4000 });
		if (reply.isError) return { isError: true };
		if (reply.structuredContent) return { data: reply.structuredContent };
		// Freefall v0.3.0 将这些对象作为单个 MCP 文本块返回。
		if (Array.isArray(reply.content) && reply.content.length === 1) {
			const [item] = reply.content;
			if (item?.type === "text" && typeof item.text === "string") return { data: JSON.parse(item.text) as unknown };
		}
		throw new LocalError("无法解析 Freefall 响应。");
	}

	async function readStatus(id: number, signal?: AbortSignal) {
		const reply = await call("freefall_task_status", { id }, signal);
		const current = status.parse(reply.data);
		if (current.task_id !== id) throw new LocalError("Freefall 任务状态无法核实。");
		return current;
	}

	async function waitForOutcome(id: number, signal: AbortSignal) {
		for (;;) {
			signal.throwIfAborted();
			const current = await readStatus(id, signal);
			if (current.outcome) return current;
			await delay(300, undefined, { signal });
		}
	}

	async function stop(taskId: number | undefined) {
		// 上游停止针对整个 Freefall 会话。专用会话内，在已知任务结束时跳过停止。
		const current = taskId === undefined ? undefined : await readStatus(taskId).catch(() => undefined);
		if (current?.outcome) return failure("Freefall 已结束当前任务，请核对桌面结果。");
		const reply = await call("freefall_stop", {}).catch(() => undefined);
		const receipt = z.object({ stopped: z.literal(true) }).safeParse(reply?.data);
		return receipt.success
			? failure("Freefall 已确认停止，请核对停止前的桌面变化。")
			: failure("无法确认 Freefall 已停止，请在本机停止任务并核对桌面结果。");
	}

	const description = `通过本机 Freefall（${mode}）执行一个桌面任务并等待终态。返回 Freefall 报告的结果，实际桌面变化需独立核对。`;
	const id = `mcp:${server}:freefall_task`;
	return {
		id,
		kind: "mcp",
		label: "Freefall",
		title: "Freefall",
		description,
		actions: [
			action(
				toolName("mcp", id),
				description,
				z.strictObject({ text: z.string().trim().min(1).max(2000) }),
				async ({ text }, parentSignal) => {
					const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(mode === "drive" ? 140_000 : 45_000)]);
					signal.throwIfAborted();
					let taskId: number | undefined;
					try {
						// 等待启动回执，避免取消消息先于启动请求生效而留下后台任务。
						const started = await call("freefall_run_task", { text: taskPrefix + text, mode });
						if (started.isError) return failure("Freefall 拒绝启动。请检查本机应用、共享范围、任务状态和模型配置。");
						taskId = task.parse(started.data).task_id;
						const { outcome, notes } = await waitForOutcome(taskId, signal);
						return {
							output: JSON.stringify({ mode, outcome, notes: notes.slice(-5).map((note) => note.slice(0, 1000)) }),
							is_error: outcome === "stopped",
						};
					} catch {
						return stop(taskId);
					}
				},
				true,
			),
		],
	};
}

/** 桌面主进程在原生授权后只使用专用 Brain 读取所选显示器。 */
export async function runFreefallDesktopTask(python: string, port: number, text: string, signal: AbortSignal) {
	const client = new Client({ name: "openagentkit-computer-use", version: "1.0.0" });
	try {
		await client.connect(
			new StdioClientTransport({
				command: python,
				args: ["-I", "-m", "freefall.cli", "mcp"],
				env: { FREEFALL_PORT: String(port) },
				stderr: "ignore",
			}),
			{ signal, timeout: 4000 },
		);
		const readOnlyPrefix = [
			"只观察所选显示器上当前可见的画面。请用简短的文字报告观察结果。",
			"禁止点击、输入、滚动、打开网页、切换应用或发送消息。当前画面无法提供所需信息时，请报告缺少的内容。",
			"获准任务",
			"",
		].join("\n");
		const tool = await freefallTool(client, "desktop", "dry-run", signal, readOnlyPrefix);
		return await tool.actions[0]!.run({ text }, signal, {
			sessionId: "",
			call: { request_event_id: "", call_id: "" },
		});
	} finally {
		await client.close();
	}
}
