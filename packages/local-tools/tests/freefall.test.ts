import { EventEmitter, once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createLocalTools } from "../src/index.js";

it("Freefall 只暴露经会话授权的任务，按任务 ID 回读终态，断开前发送停止", async () => {
	const dir = await mkdtemp(join(tmpdir(), "kit-freefall-"));
	const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
	const events = new EventEmitter();
	const starting = once(events, "starting");
	let taskId = 0;
	let polls = 0;
	function taskStatus(id: unknown) {
		if (taskId === 3 || polls++ === 0) return { task_id: id, state: "active", outcome: null, notes: [] };
		return {
			task_id: id,
			state: taskId === 1 ? "done" : "stopped",
			outcome: taskId === 1 ? "completed" : "stopped",
			notes: ["结果标记"],
		};
	}
	function toolResult(input: (typeof calls)[number]) {
		calls.push(input);
		const { name, arguments: args } = input;
		if (name === "freefall_run_task") {
			taskId++;
			polls = 0;
			if (args.text === "取消") events.emit("starting");
			return { task_id: taskId };
		}
		if (name === "freefall_task_status") return taskStatus(args.id);
		return { stopped: true };
	}
	const server = createServer(async (req, res) => {
		if (req.method !== "POST") return res.writeHead(405).end();
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (input.id === undefined) return res.writeHead(202).end();
		let result: Record<string, unknown>;
		if (input.method === "initialize") {
			result = {
				protocolVersion: "2025-06-18",
				capabilities: { tools: {} },
				serverInfo: { name: "freefall", version: "0.3.0" },
			};
		} else if (input.method === "tools/list") {
			result = {
				tools: ["freefall_run_task", "freefall_task_status", "freefall_stop", "freefall_act"].map((name) => ({
					name,
					inputSchema: { type: "object" },
				})),
			};
		} else {
			result = { content: [{ type: "text", text: JSON.stringify(toolResult(input.params)) }] };
		}
		res
			.writeHead(200, { "content-type": "application/json" })
			.end(JSON.stringify({ jsonrpc: "2.0", id: input.id, result }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("missing loopback port");
	const file = join(dir, "mcp.json");
	await writeFile(
		file,
		JSON.stringify({
			mcpServers: { freefall: { url: `http://127.0.0.1:${address.port}/mcp`, freefall_mode: "background" } },
		}),
	);
	const local = await createLocalTools({ workspace: dir, stateDir: join(dir, "state"), mcpConfig: file });
	try {
		const catalog = (await local.request({ op: "list" })) as { tools: { id: string; kind: string }[] };
		expect(catalog.tools.filter((tool) => tool.kind === "mcp").map((tool) => tool.id)).toEqual([
			"mcp:freefall:freefall_task",
		]);
		const binding = (await local.request({
			op: "bind",
			ids: ["mcp:freefall:freefall_task"],
			sessionId: "session",
			automatic: false,
		})) as { confirm: string[] };
		expect(binding.confirm).toHaveLength(1);
		const execute = (text: string, approved = true, args = {}) =>
			local.request({
				op: "execute",
				sessionId: "session",
				approved,
				call: { name: binding.confirm[0], call_id: text, request_event_id: "event", arguments: { text, ...args } },
			});
		await expect(execute("未确认", false)).resolves.toMatchObject({ is_error: true });
		await expect(execute("越权模式", true, { mode: "drive" })).resolves.toMatchObject({ is_error: true });
		expect(calls).toHaveLength(0);

		await expect(execute("搜索")).resolves.toEqual({
			is_error: false,
			output: JSON.stringify({ mode: "background", outcome: "completed", notes: ["结果标记"] }),
		});
		expect(calls.slice(0, 3)).toEqual([
			{ name: "freefall_run_task", arguments: { text: "搜索", mode: "background" } },
			{ name: "freefall_task_status", arguments: { id: 1 } },
			{ name: "freefall_task_status", arguments: { id: 1 } },
		]);
		await expect(execute("失败")).resolves.toMatchObject({
			is_error: true,
			output: expect.stringContaining('"outcome":"stopped"'),
		});
		const pending = execute("取消");
		await starting;
		await local.close();
		await expect(pending).resolves.toMatchObject({ is_error: true });
		expect(calls.at(-1)).toEqual({ name: "freefall_stop", arguments: {} });
	} finally {
		await local.close();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await rm(dir, { recursive: true, force: true });
	}
});
