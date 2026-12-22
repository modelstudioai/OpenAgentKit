import { kitLocalFunctions, type LocalToolCall, type ResourceDraftView } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import { fixture } from "./helpers/yaml-draft.ts";

async function publish() {
	const t = await fixture();
	const draft = await t.create();
	const created = await t.agent(draft);
	const op = await t.publish(draft, await t.plan(draft));
	expect((await t.wait(op.operation_id)).status).toBe("succeeded");
	const saved = await t.value<ResourceDraftView>(`/api/admin/resource-drafts/${draft.draft_id}`);
	const agent = saved.resources.find((item) => item.id === created.agent.id)!;
	return { ...t.services, agentId: agent.remote_id, version: agent.version! };
}

const read = {
	type: "function" as const,
	name: "kit_local_read",
	description: "读取文件",
	parameters: { type: "object" },
};

it("仅批次新建的 Agent 版本预置固定入口，原有演示 Agent 保持动态注册", async () => {
	const { gateway, agentId, version } = await publish();
	const detail = await gateway.getRemoteAgentVersionDetail(agentId, version);
	expect(detail?.configuration.tools).toEqual(expect.arrayContaining(kitLocalFunctions()));
	const { session_id: pinned } = await gateway.createSession({ agentId, agentVersion: version });
	expect(await gateway.getLocalTools(pinned)).toMatchObject({ mode: "preset", tools: [], pendingIds: [] });
	await expect(gateway.updateLocalTools(pinned, [], async () => {})).rejects.toMatchObject({ code: "conflict" });
	await gateway.sendMessage(pinned, { text: "请概述云端项目的 README.md" });
	expect(await gateway.getLocalTools(pinned)).toMatchObject({ requiresAction: false, pendingIds: [] });
	await gateway.interrupt(pinned);

	const { session_id: existing } = await gateway.createSession({ agentId: "agent_mock_assistant" });
	await gateway.updateLocalTools(existing, [read], async () => {});
	const dynamic = await gateway.getLocalTools(existing);
	expect(dynamic.mode).toBeUndefined();
	expect(dynamic.tools).toEqual([read]);
});

it("新发布的 Agent 按本轮授权清单调用本机，断连停止后可重试，未授权或拒绝不重发", async () => {
	const { gateway, sessions, agentId } = await publish();
	const { session_id: id } = await gateway.createSession({ agentId });
	const state = () => sessions.localTools(id);
	const start = async () => {
		await gateway.sendMessage(id, { text: "请用本地工具读取工作目录里的 note.md，原样回复第一行" });
		const { mode, pending } = await state();
		expect(mode).toBe("preset");
		expect(pending).toMatchObject([{ name: "kit_local_catalog", arguments: {} }]);
		return pending[0]!;
	};
	const respond = (call: LocalToolCall, output: string, is_error = false) =>
		gateway.sendFunctionOutput(id, { ...call, output, is_error });
	const catalog = JSON.stringify({ tools: [read] });
	const abandoned = await start();
	expect((await state()).pending).toEqual([abandoned]);
	await gateway.interrupt(id);
	await expect(respond(abandoned, catalog)).rejects.toMatchObject({ code: "conflict" });
	await respond(await start(), JSON.stringify({ tools: [] }));
	expect((await state()).pending).toEqual([]);
	await vi.waitFor(async () => expect((await gateway.getSession(id))?.status).toBe("idle"));

	const request = await start();
	await respond(request, catalog);
	const { pending } = await state();
	expect(pending).toMatchObject([
		{
			name: "kit_local_call",
			arguments: { name: "kit_local_read", arguments: { path: "note.md" } },
		},
	]);
	const call = pending[0]!;
	expect(request.session_thread_id).toBeUndefined();
	expect(call.session_thread_id).toBe(request.session_thread_id);
	await respond(call, "用户拒绝", true);
	await expect(respond(call, "迟到的结果")).rejects.toMatchObject({ code: "conflict" });
	await vi.waitFor(async () => expect((await gateway.getSession(id))?.status).toBe("idle"));
	expect((await state()).pending).toEqual([]);
	await respond(await start(), catalog);
	const next = (await state()).pending[0]!;
	expect(next.call_id).not.toBe(call.call_id);
	await respond(next, "note.md 第一行");
	await vi.waitFor(async () => expect((await gateway.getSession(id))?.status).toBe("idle"));
	expect((await state()).pending).toEqual([]);
});
