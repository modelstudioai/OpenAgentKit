import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import type { ProviderGateway } from "../src/gateway/types.ts";
import { bindTools } from "../src/services/agents-local-file-tool.ts";
import { createMaBashGateway, createMaLocalFileRuntime } from "../src/services/ma-local-file-runtime.ts";
import { createSessionMutations } from "../src/services/session-mutations.ts";

const user = (id: string): SessionEvent => ({ type: "message", role: "user", event_id: id });
const pending = (ids: string[]): SessionEvent => ({
	type: "session_status",
	metadata: { status: "idle", stop_reason: { type: "requires_action", pending_call_ids: ids } },
});
function call(id: string, alias = "local_read", metadata?: SessionEvent["metadata"]): SessionEvent {
	return {
		type: "function_call",
		role: "assistant",
		event_id: `event-${id}`,
		content: [{ type: "data", data: { call_id: id, name: alias, arguments: '{"path":"report"}' } }],
		metadata,
	};
}
function setup(pages: SessionEvent[][], ids = ["c"], events: SessionEvent[] = []) {
	const snapshot = { registered: ["local_read", "local_write"], pendingCallIds: ids, batchId: "b" };
	const actions = {
		listEvents: vi.fn<ProviderGateway["listEvents"]>(async (_session, options) => {
			const page = Number(options?.pageToken ?? "0");
			return { events: pages[page] ?? [], next_page_token: page + 1 < pages.length ? String(page + 1) : null };
		}),
		readState: vi.fn(async () => snapshot),
		postResult: vi.fn<NonNullable<ProviderGateway["maLocalActions"]>["postResult"]>(async () => {}),
	};
	const legacy: Pick<ProviderGateway, "listEvents" | "streamEvents" | "maLocalActions"> = {
		maLocalActions: actions,
		listEvents: vi.fn(async () => {
			throw new Error("Public history is redacted");
		}),
		async *streamEvents(_session, options) {
			options?.onReady?.();
			yield* events;
		},
	};
	const keys = new Set<string>();
	const results = {
		has: async (_session: string, key: string) => keys.has(key),
		claim: async (_session: string, key: string) => {
			if (keys.has(key)) return false;
			keys.add(key);
			return true;
		},
	};
	const memberActive = vi.fn(async (_id: string) => true);
	const tools = bindTools({ root: "/fixture" });
	const execute = vi.spyOn(tools, "execute").mockResolvedValue({ ok: true, data: "private contents" });
	const resolveTools = vi.fn((_slug: string, _id: string) => tools);
	const localTools = ["local_read"];
	const validateBash = vi.fn(async () => {});
	const index = {
		get: async () => ({
			session_api: "ma" as const,
			purpose: "experience" as const,
			agent_slug: "pilot",
			subject_id: "member",
			ma_local_tools: localTools,
		}),
	};
	const runtime = () =>
		createMaLocalFileRuntime({
			legacy,
			results,
			index,
			mutations: createSessionMutations(async () => false),
			resolveTools,
			memberActive,
			validateBash,
		});
	async function stream(options?: Parameters<ProviderGateway["streamEvents"]>[1]) {
		for await (const _ of runtime().stream("sess", options)) {
			/* consume upstream */
		}
	}
	return {
		actions,
		legacy,
		index,
		keys,
		results,
		memberActive,
		tools,
		execute,
		resolveTools,
		stream,
		snapshot,
		localTools,
		validateBash,
	};
}
it("跨页恢复当前根线程调用，混合批次不动人工审批、其他工具、子线程或已完成调用", async () => {
	const ids = ["older", "c", "child", "ambiguous", "untrusted", "approval", "write", "done"];
	const c = call("c", "local_read", { thread_id: "thrd_main", session_thread_id: "sthr_target" });
	const fixtures = setup(
		[
			[user("prior"), call("older"), user("current"), c],
			[
				call("child", "local_read", { thread_id: "sthr_1" }),
				call("ambiguous"),
				call("ambiguous", "local_read", { thread_id: "sthr_1" }),
				call("untrusted", "local_read", { thread_id: "unknown" }),
				call("approval"),
				{ ...call("approval"), type: "tool_approval_request" },
				call("write", "local_write"),
				call("done"),
				{ ...call("done"), type: "function_call_output" },
				pending(ids),
			],
		],
		ids,
		[c, pending(ids)],
	);
	const resumed = vi.fn();
	await fixtures.stream({ onLocalActionResumed: resumed });
	expect(fixtures.execute).toHaveBeenCalledTimes(1);
	expect(fixtures.execute.mock.calls[0]?.[0]).toMatchObject({ name: "read", arguments: { path: "report" } });
	expect(fixtures.actions.postResult.mock.calls.map(([, id]) => id)).toEqual(["c"]);
	expect(resumed).not.toHaveBeenCalled();
});

it("回填响应未知后重连只对账，不重新读文件或提交结果", async () => {
	const fixture = setup([[user("u"), call("c")]]);
	fixture.actions.postResult.mockRejectedValueOnce(new Error("connection closed"));
	await expect(fixture.stream()).rejects.toThrow("connection closed");
	await fixture.stream();
	expect(fixture.execute).toHaveBeenCalledTimes(1);
	expect(fixture.actions.postResult).toHaveBeenCalledTimes(1);
});

it("读取中取消不占用回填标识，重连能处理相同调用", async () => {
	const controller = new AbortController();
	const fixture = setup([[user("u"), call("c")]]);
	fixture.execute.mockImplementationOnce(async () => {
		controller.abort();
		return { ok: true, data: "discard" };
	});
	await expect(fixture.stream({ signal: controller.signal })).rejects.toThrow();
	expect(fixture.keys.size).toBe(0);
	expect(fixture.actions.postResult).not.toHaveBeenCalled();
	const resumed = vi.fn();
	await fixture.stream({ onLocalActionResumed: resumed });
	expect(fixture.actions.postResult).toHaveBeenCalledTimes(1);
	expect(resumed).toHaveBeenCalledWith(["c"]);
});

it.each(["scope", "member"])("读取后 %s 授权变更时只回填权限错误", async (mode) => {
	const fixture = setup([[user("u"), call("c")]]);
	fixture.execute.mockImplementationOnce(async () => {
		if (mode === "scope") fixture.resolveTools.mockReturnValue(bindTools({ root: "/another" }));
		else fixture.memberActive.mockResolvedValue(false);
		return { ok: true, data: "private contents" };
	});
	await fixture.stream();
	expect(fixture.actions.postResult.mock.calls[0]?.[2]).toEqual({
		isError: true,
		output: expect.stringContaining("permission_denied"),
	});
});

it("已经结束的回合、缺实时待处理名单、缺用户边界都不启动读取", async () => {
	for (const fixture of [
		setup([[user("u"), call("c"), { type: "session_status", metadata: { status: "idle" } }]]),
		setup([[call("c")]]),
		setup([[user("u"), call("c"), pending(["human"])]], []),
	]) {
		await fixture.stream();
		expect(fixture.execute).not.toHaveBeenCalled();
		expect(fixture.actions.postResult).not.toHaveBeenCalled();
	}
});

it("旧 MA 会话只在本地和上游登记相同 local_ls 后按旧格式列出文件", async () => {
	const root = mkdtempSync(join(tmpdir(), "kit-ma-legacy-list-"));
	try {
		mkdirSync(join(root, "report"));
		writeFileSync(join(root, "report", "notes.txt"), "notes");
		const fixture = setup([[user("u"), call("c", "local_ls")]]);
		fixture.resolveTools.mockReturnValue(bindTools({ root }));
		fixture.snapshot.registered.push("local_ls");
		await fixture.stream();
		expect(fixture.actions.postResult).not.toHaveBeenCalled();
		fixture.localTools.push("local_ls");
		await fixture.stream();
		expect(fixture.actions.postResult.mock.calls[0]?.[2]).toEqual({
			isError: false,
			output: JSON.stringify({ files: ["report/notes.txt"], next_cursor: null }),
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("不会用 SDK 显示用的空参数或仅有 metadata 的函数快照执行 local_ls", async () => {
	const fixture = setup([
		[
			user("u"),
			{
				type: "function_call",
				event_id: "e",
				role: "assistant",
				metadata: { call_id: "c", tool_name: "local_ls", tool_input: {} },
				content: [{ type: "data", data: { call_id: "c", name: "local_ls" } }],
			},
		],
	]);
	fixture.snapshot.registered.push("local_ls");
	fixture.localTools.push("local_ls");
	await fixture.stream();
	expect(fixture.execute).not.toHaveBeenCalled();
	expect(fixture.actions.postResult).not.toHaveBeenCalled();
});

it("SSE 比详情和历史先可见时重新查询，收到完整函数后回填", async () => {
	const pages = [[user("u"), call("c")]];
	const fixture = setup(pages, ["c"], [pending(["c"])]);
	const empty = { ...fixture.snapshot, pendingCallIds: [] };
	fixture.actions.readState.mockResolvedValueOnce(empty).mockResolvedValueOnce(empty);
	fixture.actions.listEvents.mockResolvedValueOnce({ events: [user("u")], next_page_token: null });
	await fixture.stream();
	expect(fixture.execute).toHaveBeenCalledTimes(1);
	expect(fixture.actions.postResult).toHaveBeenCalledTimes(1);
});

it("最后一次等待通知早于详情时抛可重试错误，单靠通知不读本机，重连 ready 可以恢复", async () => {
	const fixture = setup([[user("u"), call("c")]], [], [pending(["c"])]);
	fixture.actions.listEvents.mockResolvedValueOnce({ events: [user("u")], next_page_token: null });
	await expect(fixture.stream()).rejects.toMatchObject({ retryable: true });
	expect(fixture.execute).not.toHaveBeenCalled();
	expect(fixture.actions.postResult).not.toHaveBeenCalled();
	fixture.snapshot.pendingCallIds = ["c"];
	await fixture.stream();
	expect(fixture.actions.postResult).toHaveBeenCalledTimes(1);
	expect(fixture.legacy.listEvents).not.toHaveBeenCalled();
}, 10000);

it("异步登记回填期间订阅取消，仍用独立信号交付一次", async () => {
	const fixture = setup([[user("u"), call("c")]]);
	const controller = new AbortController();
	const claim = fixture.results.claim;
	fixture.results.claim = async (sessionId, key) => {
		const claimed = await claim(sessionId, key);
		controller.abort();
		return claimed;
	};
	await expect(fixture.stream({ signal: controller.signal })).rejects.toThrow();
	expect(fixture.actions.postResult.mock.calls[0]?.[3].aborted).toBe(false);
	await fixture.stream();
	expect(fixture.execute).toHaveBeenCalledTimes(1);
	expect(fixture.actions.postResult).toHaveBeenCalledTimes(1);
});

it.each(["write", "edit"])("原生 %s 在变更前持久去重，回执未知后保留实际差异且不重放", async (name) => {
	const root = mkdtempSync(join(tmpdir(), "kit-ma-mutation-"));
	try {
		const alias = `local_${name}`;
		const path = join(root, "report");
		const edit = name === "edit";
		if (edit) writeFileSync(path, "old\n");
		const args = edit
			? {
					path: "report",
					oldString: "old",
					newString: "fresh",
					expectedRevision: createHash("sha256").update("old\n").digest("hex"),
				}
			: { path: "report", content: "fresh\n" };
		const event: SessionEvent = {
			...call("c", alias),
			content: [{ type: "data", data: { call_id: "c", name: alias, arguments: JSON.stringify(args) } }],
		};
		const f = setup([[user("u"), event]]);
		f.localTools.push(alias);
		f.snapshot.registered.push(alias);
		const writable = bindTools({ root, writableRoots: [root] });
		const execute = writable.execute;
		const spy = vi.spyOn(writable, "execute").mockImplementation((input) => {
			expect(f.keys.size).toBe(1);
			return execute(input);
		});
		f.resolveTools.mockReturnValue(writable);
		f.actions.postResult.mockRejectedValueOnce(new Error("lost"));
		await expect(f.stream()).rejects.toThrow("lost");
		await f.stream();
		expect(spy).toHaveBeenCalledTimes(1);
		expect(f.actions.postResult).toHaveBeenCalledTimes(1);
		expect(readFileSync(path, "utf8")).toBe("fresh\n");
		expect(JSON.parse(f.actions.postResult.mock.calls[0]![2].output)).toMatchObject({
			path: "report",
			tool_name: alias,
			operation: edit ? "update" : "create",
			revision: createHash("sha256").update("fresh\n").digest("hex"),
			diff: { added: 1, removed: edit ? 1 : 0, patch: expect.stringContaining("+fresh"), truncated: false },
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("原生 Bash 限定当前根线程、云端函数、会话登记和成员；审批后以原 call_id 回填", async () => {
	const f = setup(
		[[user("u"), call("c", "local_bash"), call("child", "local_bash", { thread_id: "sthr_child" }), call("read")]],
		["c", "child", "read"],
	);
	const shell = createMaBashGateway(f.legacy, f.index, f.memberActive);
	const signal = AbortSignal.timeout(3000);
	f.snapshot.registered.push("local_bash");
	expect((await shell.readRequiredActions("sess", signal)).calls).toEqual([]);
	f.localTools.push("local_bash");
	f.memberActive.mockResolvedValueOnce(false);
	expect((await shell.readRequiredActions("sess", signal)).calls).toEqual([]);
	const [command] = (await shell.readRequiredActions("sess", signal)).calls;
	expect(command).toMatchObject({ name: "local_bash", call_id: "c", arguments: { path: "report" } });
	expect((await shell.readRequiredActions("sess", signal)).calls).toEqual([command]);
	await f.stream();
	expect(f.validateBash).toHaveBeenCalledWith("sess", "member", "pilot", expect.anything());
	expect(f.execute.mock.calls.some(([input]) => input.name === "bash")).toBe(false);
	await shell.postToolResult("sess", command!, { success: true, output: '{"job_id":"j"}' }, "key");
	expect(f.actions.postResult).toHaveBeenCalledWith(
		"sess",
		"c",
		{ output: '{"job_id":"j"}', isError: false },
		expect.any(AbortSignal),
	);
	f.snapshot.pendingCallIds = [];
	await expect(shell.postToolResult("sess", command!, { success: true, output: "stale" }, "key")).rejects.toMatchObject(
		{ code: "conflict" },
	);
});
