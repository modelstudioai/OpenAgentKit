import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalTools } from "@openagentkit/local-tools";
import { expect, test, vi } from "vitest";
import { desktopCatalog } from "./skydive-tools.ts";

test("独立桌面清单不能调用 Shell，拒绝不执行，原任务重放不会重复操作", async () => {
	const dir = await mkdtemp(join(tmpdir(), "sky-tools-"));
	const run = vi.fn(async () => ({ value: { task_id: "job-1", status: "running" } }));
	const hostTools = desktopCatalog(run);
	const local = await createLocalTools({ workspace: dir, stateDir: join(dir, "ledger"), hostTools });
	try {
		const list = (await local.request({ op: "list" })) as { tools: { id: string }[] };
		expect(list.tools.map((t) => t.id)).toEqual(["skydive_task", "skydive_invite", "skydive_status", "skydive_cancel"]);
		const { bindingId, confirm } = (await local.request({
			op: "bind",
			sessionId: "s",
			ids: ["skydive_task", "skydive_cancel"],
			automatic: false,
		})) as { bindingId: string; confirm: string[] };
		expect(confirm).toEqual(["kit_local_mcp_skydive_cancel"]);
		const call = {
			name: "kit_local_mcp_skydive_task",
			arguments: { objective: "按利润排序" },
			request_event_id: "e",
			call_id: "c",
		};
		const input = { op: "execute", bindingId, sessionId: "s", approved: false, call };
		const cancel = { ...call, name: "kit_local_mcp_skydive_cancel", arguments: { task_id: "job-1" } };
		expect(await local.request({ ...input, call: cancel })).toMatchObject({ is_error: true });
		expect(await local.request({ ...input, call: { ...call, name: "kit_local_shell" } })).toMatchObject({
			is_error: true,
		});
		expect(run).not.toHaveBeenCalled();
		expect(await local.request(input)).toMatchObject({ is_error: false });
		await local.request(input);
		expect(run).toHaveBeenCalledTimes(1);
	} finally {
		await local.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("只有原委派可中断，回执重放、同轮其他调用、跨轮及旧绑定取消不改变任务归属", async () => {
	const dir = await mkdtemp(join(tmpdir(), "sky-tools-"));
	const cancel = vi.fn();
	const run = vi.fn(async () => ({ value: { task_id: "job", status: "paused" }, cancel }));
	const local = await createLocalTools({
		workspace: dir,
		stateDir: join(dir, "ledger"),
		hostTools: desktopCatalog(run),
	});
	const bind = async () => {
		const result = await local.request({ op: "bind", sessionId: "s", ids: ["skydive_task"], automatic: false });
		expect(result).toMatchObject({ scopedCancellation: true });
		return (result as { bindingId: string }).bindingId;
	};
	try {
		await local.request({ op: "list" });
		const first = await bind();
		const bindingId = await bind();
		const owner = { sessionId: "s", bindingId, turnEventId: "turn" };
		const call = { request_event_id: "event", call_id: "call" };
		const execute = {
			op: "execute",
			...owner,
			approved: false,
			call: { ...call, name: "kit_local_mcp_skydive_task", arguments: { objective: "查看数据" } },
		};
		const result = await local.request(execute);
		expect(result).toEqual({ output: JSON.stringify({ task_id: "job", status: "paused" }), is_error: false });
		expect(await local.request({ ...execute, turnEventId: "other" })).toEqual(result);
		expect(run).toHaveBeenCalledOnce();
		await local.request({ op: "cancel" });
		for (const mismatch of [
			{ bindingId: first },
			{ sessionId: "other" },
			{ turnEventId: "other" },
			{ call: { ...call, request_event_id: "other" } },
			{ call: { ...call, call_id: "other" } },
			{ call: { ...call, session_thread_id: "thrd_other" } },
		])
			await local.request({ op: "cancel", target: { ...owner, ...mismatch } });
		expect(cancel).not.toHaveBeenCalled();
		await local.request({ op: "cancel", target: { ...owner, call: { ...call, session_thread_id: "thrd_main" } } });
		await local.request({ op: "cancel", target: owner });
		expect(cancel).toHaveBeenCalledOnce();
	} finally {
		await local.close();
		await rm(dir, { recursive: true, force: true });
	}
});
