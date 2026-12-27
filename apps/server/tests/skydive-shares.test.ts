import { expect, it, vi } from "vitest";
import { fixture } from "./helpers/yaml-draft.ts";

it("开通回执没有到达前不授予临时引导，只有仍在共享的通道可确认，关闭后迟到续期不能恢复", async () => {
	const { services } = await fixture();
	const { catalog, kitSessions, gateway } = services;
	try {
		await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
		await catalog.setStatus("assistant", "listed");
		const { session_id: id } = await kitSessions.create("owner", { agent_slug: "assistant" });
		await kitSessions.send("owner", id, { text: "多智能体 A" });
		const hint = await kitSessions.send("owner", id, { text: "补充", delivery: "next_turn" });
		const open = async () =>
			(await kitSessions.skydive("owner", id, { op: "share_open", defer_activation: true })).channel!;
		const activate = (channel: string) => kitSessions.skydive("owner", id, { op: "share_renew", channel });
		const close = (channel: string) => kitSessions.skydive("owner", id, { op: "share_close", channel });
		const direct = () => kitSessions.send("owner", id, { text: "调整", delivery: "steer" });
		const promote = () => kitSessions.inbox("owner", id, { action: "steer", event_id: hint.event_ids[0]! });
		const send = vi.spyOn(gateway, "sendMessage");
		const update = vi.spyOn(gateway, "updateInbox");
		const old = await open();
		await expect(direct()).rejects.toMatchObject({ code: "forbidden" });
		await expect(promote()).rejects.toMatchObject({ code: "forbidden" });
		expect(send).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
		expect((await kitSessions.inbox("owner", id)).items).toHaveLength(1);
		const current = await open();
		await expect(activate(old)).rejects.toMatchObject({ code: "conflict" });
		await activate(current);
		await close(old);
		await direct();
		await promote();
		expect(send).toHaveBeenCalledOnce();
		expect(update).toHaveBeenCalledOnce();
		await close(current);
		await expect(activate(current)).rejects.toMatchObject({ code: "conflict" });
		await expect(direct()).rejects.toMatchObject({ code: "forbidden" });
	} finally {
		await services.close();
	}
});

it.each(["open", "share_open"] as const)("%s 在会话切换后才通过查权，不能覆盖新会话的通道", async (op) => {
	const { services } = await fixture();
	const { catalog, kitSessions, gateway, sessionIndex } = services;
	try {
		await catalog.upsert({ slug: "assistant", display_name: "Assistant", remote_agent_id: "agent_mock_assistant" });
		await catalog.setStatus("assistant", "listed");
		const create = async () => (await kitSessions.create("owner", { agent_slug: "assistant" })).session_id;
		const first = await create();
		const second = await create();
		const voice = vi.fn(async (_: string, id: string) => ({ channel: id }));
		gateway.skydive = voice;
		const read = sessionIndex.getForSubject.bind(sessionIndex);
		let resolve!: () => void;
		const gate = new Promise<void>((yes) => {
			resolve = yes;
		});
		vi.spyOn(sessionIndex, "getForSubject").mockImplementationOnce(async (...args) => {
			await gate;
			return read(...args);
		});
		const delayed = kitSessions.skydive("owner", first, { op });
		const share = await kitSessions.skydive("owner", second, { op: "share_open" });
		await kitSessions.skydive("owner", second, { op: "open" });
		resolve();
		await expect(delayed).rejects.toMatchObject({ code: "conflict" });
		expect(voice).toHaveBeenCalledOnce();
		expect(voice.mock.calls[0]?.[1]).toBe(second);
		const renew = () => kitSessions.skydive("owner", second, { op: "share_renew", channel: share.channel! });
		await expect(renew()).resolves.toEqual({});
		// 前一会话取消开通也不能破坏已经生效的通道。
		const controller = new AbortController();
		const abandoned = kitSessions.skydive("owner", first, { op }, controller.signal);
		controller.abort();
		await expect(abandoned).rejects.toMatchObject({ code: "conflict" });
		await expect(renew()).resolves.toEqual({});
		expect(voice).toHaveBeenCalledOnce();
	} finally {
		await services.close();
	}
});
