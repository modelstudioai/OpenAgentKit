import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceBashAvailable } from "@openagentkit/collaboration-sdk/node";
import { PROTOCOL_VERSION } from "@openagentkit/sdk/protocol";
import { createSseStream } from "@openagentkit/sdk/stream";
import { setDefaultFetch } from "@openagentpack/sdk";
import { expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createKitServices } from "../src/services/index.ts";
import { openDatabase } from "../src/store/db.ts";

const calls = [
	{ id: "list", name: "local_glob", args: { pattern: "**/*" } },
	{ id: "match", name: "local_glob", args: { pattern: "*.txt" } },
	{ id: "search", name: "local_grep", args: { pattern: "needle", literal: true } },
	{ id: "read", name: "local_read", args: { path: "notes.txt", offset: 2, limit: 1 } },
	{ id: "long-line", name: "local_read", args: { path: "extra.md", limit: 1 } },
	{ id: "outside", name: "local_read", args: { path: "../outside.txt" } },
];
type Tool = { type: string; name?: string };
type ToolOutput = {
	type: "function_call_output";
	role: "tool";
	content: [{ type: "data"; data: { call_id: string; output: string } }];
	is_error?: boolean;
};

function mockMa(requests: { id: string; name: string; args: object }[] = calls, nativeIds = false) {
	const id = "sesn_readonly";
	const agentId = "agent_native";
	const builtin = { type: "builtin_toolkit", configs: [{ name: "read" }] };
	const pending = new Set(requests.map((c) => c.id));
	const outputs = new Map<string, ToolOutput>();
	const posts: string[] = [];
	const agent: { id: string; version?: number; tools: Tool[] } = { id: agentId, tools: [] };
	const session = () => ({
		id,
		agent,
		status: "idle",
		stop_reason: pending.size
			? {
					type: "requires_action",
					...(nativeIds
						? { pending_function_call_ids: [...pending] }
						: { pending_batch_id: "batch", pending_call_ids: [...pending] }),
				}
			: { type: "completed" },
	});
	const message = { object: "message", status: "completed", thread_id: "thrd_fixture" };
	const first = {
		...message,
		type: "message",
		id: "msg_user",
		role: "user",
		content: [{ type: "text", text: "读取我授权的本机文件" }],
	};
	const history = requests.map((c) => ({
		...message,
		type: "function_call",
		role: "assistant",
		id: `msg_${c.id}`,
		content: [{ type: "data", data: { call_id: c.id, name: c.name, arguments: JSON.stringify(c.args) } }],
	}));
	let publish: ((event: object) => void) | undefined;
	const stream = () => {
		const status = {
			...message,
			type: "session_status",
			id: "status_pending",
			content: [{ type: "data", data: { session_status: "idle", stop_reason: session().stop_reason } }],
		};
		return new Response(
			new ReadableStream({
				start(controller) {
					publish = (event) =>
						controller.enqueue(new TextEncoder().encode(`event: message\ndata: ${JSON.stringify(event)}\n\n`));
					publish(status);
				},
			}),
			{ headers: { "content-type": "text/event-stream" } },
		);
	};
	function acceptOutput(body: RequestInit["body"]) {
		const {
			input: [result],
		} = JSON.parse(String(body)) as { input: [ToolOutput] };
		const callId = result.content[0].data.call_id;
		posts.push(callId);
		expect(result.type).toBe("function_call_output");
		expect(result.role).toBe("tool");
		expect(pending.delete(callId)).toBe(true);
		outputs.set(callId, result);
		if (!pending.size) {
			publish?.({ ...first, id: "msg_answer", role: "assistant", content: [{ type: "text", text: "文件已检索" }] });
			publish?.({
				...message,
				id: "status_done",
				type: "session_status",
				content: [{ type: "data", data: { session_status: "idle", stop_reason: { type: "completed" } } }],
			});
		}
		return Response.json({ data: [{ ...result, id: `result_${callId}` }] });
	}
	setDefaultFetch(async (input, init) => {
		const url = new URL(String(input));
		switch (`${init?.method ?? "GET"} ${url.pathname}`) {
			case `GET /agents/${agentId}`:
				return Response.json({ id: agentId, version: 3, tools: [builtin] });
			case "POST /sessions":
				Object.assign(agent, JSON.parse(String(init?.body)).agent);
				return Response.json({ id, status: "idle" });
			case `GET /sessions/${id}`:
				return Response.json(session());
			case `GET /sessions/${id}/events/stream`:
				return stream();
			case `POST /sessions/${id}/events`:
				return acceptOutput(init?.body);
			case `GET /sessions/${id}/events`:
				// 用户事件和函数调用分属两页，测试进入已有会话时的恢复。
				return Response.json(
					url.searchParams.get("page") === "calls"
						? { data: history, has_more: false }
						: { data: [first], has_more: true, next_page: "calls" },
				);
			default:
				throw new Error(`Unexpected MA request ${init?.method} ${url.pathname}`);
		}
	});
	return { id, agentId, agent, builtin, outputs, posts, replayPendingRead: () => pending.add("read") };
}

it.each([false, true])(
	"本地成员创建原生会话后，通过 MA SDK 读取临时目录并按 call_id 回填三种工具结果，选择子目录：%s",
	async (selectFolder) => {
		const dir = mkdtempSync(join(tmpdir(), "kit-ma-chat-"));
		const root = join(dir, "allowed");
		mkdirSync(root);
		const folder = selectFolder ? join(root, "chosen") : root;
		if (selectFolder) {
			mkdirSync(folder);
			writeFileSync(join(root, "sibling.txt"), "outside workspace");
		}
		writeFileSync(join(folder, "notes.txt"), "first\nneedle second\nlast");
		const largeText = `${"x".repeat(65536)}\r\nlast`;
		writeFileSync(join(folder, "extra.md"), largeText);
		writeFileSync(join(dir, "outside.txt"), "private-outside");
		const env = {
			KIT_GATEWAY: "sdk",
			KIT_DATA_DIR: dir,
			BAILIAN_BASE_URL: "https://ma.example.test",
			BAILIAN_API_KEY: "test-key",
		};
		const remote = mockMa();
		let services = createKitServices(loadConfig(env), openDatabase(dir));
		const abort = new AbortController();
		try {
			const password = "LocalTest!2026";
			const { member } = await services.members.create(
				{
					username: "local-reader",
					display_name: "Reader",
					auth_type: "local",
					password_mode: "custom",
					password,
				},
				"test",
			);
			const login = await services.memberAuth.login({ username: member.username, password });
			await services.catalog.upsert({ slug: "files", display_name: "Files", remote_agent_id: remote.agentId });
			await services.catalog.setStatus("files", "listed");
			await services.close();
			const config = loadConfig({
				...env,
				KIT_MA_CHAT_FILE_ROOTS: JSON.stringify({ files: { member_roots: { [member.member_id]: root } } }),
			});
			services = createKitServices(config, openDatabase(dir));
			const app = createApp(services);
			const headers = {
				"content-type": "application/json",
				"x-kit-protocol-version": PROTOCOL_VERSION,
				authorization: `Bearer ${login.access_token}`,
			};
			const created = await app.request("/api/kit/sessions", {
				method: "POST",
				headers,
				body: JSON.stringify({
					agent_slug: "files",
					...(selectFolder ? { local_workspace: { kind: "directory", path: "chosen" } } : {}),
				}),
			});
			expect(created.status).toBe(201);
			const names = [...new Set(calls.map((c) => c.name))];
			expect(remote.agent.tools).toContainEqual(remote.builtin);
			expect(
				remote.agent.tools
					.filter((t) => t.type === "function")
					.map((t) => t.name)
					.sort(),
			).toEqual(names.sort());
			expect((await services.sessionIndex.get(remote.id))?.ma_local_tools.slice().sort()).toEqual(names);
			const endpoint = `/api/kit/sessions/${remote.id}`;
			expect((await app.request(`${endpoint}/events`, { headers })).status).toBe(200);
			expect(remote.outputs.size).toBe(0);
			const response = await app.request(`${endpoint}/stream`, { headers, signal: abort.signal });
			expect(response.status).toBe(200);
			const received: string[] = [];
			const stream = createSseStream(response.body!, {
				signal: AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]),
			});
			for await (const frame of stream) {
				if (frame.event === "error") throw new Error(frame.data);
				if (frame.event !== "event") continue;
				const event = JSON.parse(frame.data);
				received.push(event.event_id);
				if (event.event_id === "status_done") break;
			}
			expect(received).toContain("msg_answer");
			expect(received).toContain("status_done");
			expect(remote.outputs.size).toBe(calls.length);
			const output = (callId: string) => remote.outputs.get(callId)!.content[0].data.output;
			expect(JSON.parse(output("list")).files).toEqual(["extra.md", "notes.txt"]);
			expect(JSON.parse(output("match")).files).toEqual(["notes.txt"]);
			expect(JSON.parse(output("search"))).toEqual({
				matches: [{ path: "notes.txt", line: 2, text: "needle second" }],
				truncated: false,
				skipped: { files: { too_large: 1 } },
			});
			expect(JSON.parse(output("long-line"))).toEqual({
				path: "extra.md",
				content: `${"x".repeat(8192)}\r\n`,
				revision: createHash("sha256").update(largeText).digest("hex"),
				next_offset: 2,
				truncated_lines: [1],
			});
			expect(JSON.parse(output("read"))).toMatchObject({
				path: "notes.txt",
				content: "needle second\n",
				next_offset: 3,
			});
			expect(remote.outputs.get("outside")?.is_error).toBe(true);
			expect(output("outside")).toContain("[out_of_scope]");
			expect(output("outside")).not.toContain(root);
			expect(output("outside")).not.toContain("private-outside");
			abort.abort();
			await response.body?.cancel();

			// 模拟进程重启后，MA 仍返回旧的待处理调用且历史尚无回显。
			await services.close();
			remote.replayPendingRead();
			services = createKitServices(config, openDatabase(dir));
			const resumed = services.gateway.streamEvents(remote.id, { signal: AbortSignal.timeout(6000) });
			for await (const event of resumed) {
				if (event.type === "session_status") break;
			}
			expect(remote.posts).toEqual(calls.map((call) => call.id));
		} finally {
			abort.abort();
			await services.close();
			setDefaultFetch(undefined);
			rmSync(dir, { recursive: true, force: true });
		}
	},
	15000,
);

it.skipIf(!workspaceBashAvailable()).each(["allow", "deny"] as const)(
	"只启用原生 MA 时，六个工具在授权目录注册，启动任务的 %s 决策按同一 call_id 返回",
	async (result) => {
		const dir = mkdtempSync(join(tmpdir(), "kit-ma-shell-"));
		writeFileSync(
			join(dir, "dev.cjs"),
			'require("node:http").createServer((_req,res)=>res.end("native-ma")).listen(0,"127.0.0.1")',
		);
		const command = "node dev.cjs";
		const remote = mockMa([{ name: "local_bash", id: "shell", args: { command, run_in_background: true } }], true);
		const config = loadConfig({
			KIT_GATEWAY: "sdk",
			KIT_DATA_DIR: dir,
			BAILIAN_BASE_URL: "https://ma.example.test",
			BAILIAN_API_KEY: "fixture",
		});
		const grants = new Map<string, { root: string; writableRoots: string[]; bash: boolean }>();
		config.maChatFileRoots = new Map([["dev", { members: grants }]]);
		const services = createKitServices(config, openDatabase(dir));
		try {
			const { member } = await services.members.create(
				{
					username: "developer",
					display_name: "developer",
					auth_type: "local",
					password_mode: "custom",
					password: "Fixture!Password26",
				},
				"test",
			);
			grants.set(member.member_id, { root: dir, writableRoots: [dir], bash: true });
			await services.sessions.create({
				subjectId: member.member_id,
				agentSlug: "dev",
				remoteAgentId: remote.agentId,
				localMember: true,
				localWorkspace: { kind: "directory", path: "." },
			});
			expect(
				remote.agent.tools
					.filter((tool) => tool.type === "function")
					.map((tool) => tool.name)
					.sort(),
			).toEqual(["local_glob", "local_grep", "local_read", "local_write", "local_edit", "local_bash"].sort());
			const {
				requests: [request],
			} = await services.sessions.toolApprovals(remote.id);
			expect(request).toMatchObject({
				name: "local_bash",
				call_id: "shell",
				actionable: true,
				arguments: { command, action: "start" },
			});
			const decision = { batch_id: request!.batch_id, call_id: request!.call_id, result };
			await expect(services.sessions.respondToolApproval(remote.id, decision, false)).rejects.toMatchObject({
				code: "forbidden",
			});
			expect(remote.posts).toEqual([]);
			await services.sessions.respondToolApproval(remote.id, decision);
			const receipt = remote.outputs.get("shell")!;
			expect(receipt).toMatchObject({ type: "function_call_output", role: "tool" });
			expect(Boolean(receipt.is_error)).toBe(result === "deny");
			await expect(services.sessions.respondToolApproval(remote.id, decision)).rejects.toMatchObject({
				code: "conflict",
			});
			expect(remote.posts).toEqual(["shell"]);
			const { jobs } = await services.localJobs.list(remote.id, member.member_id);
			if (result === "allow") {
				const job = JSON.parse(receipt.content[0].data.output);
				expect(jobs).toContainEqual(expect.objectContaining({ job_id: job.job_id, status: "running" }));
				expect(await (await fetch(job.url)).text()).toBe("native-ma");
				await expect(services.localJobs.stop(remote.id, "other", job.job_id)).rejects.toMatchObject({
					code: "not_found",
				});
				expect(await services.localJobs.stop(remote.id, member.member_id, job.job_id)).toMatchObject({
					status: "stopped",
				});
				await expect(fetch(job.url)).rejects.toThrow();
			} else {
				expect(jobs).toEqual([]);
			}
		} finally {
			await services.close();
			setDefaultFetch(undefined);
			rmSync(dir, { recursive: true, force: true });
		}
	},
	20_000,
);
