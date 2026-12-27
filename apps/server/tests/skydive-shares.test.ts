import { expect, it, vi } from "vitest";
import { fixture } from "./helpers/yaml-draft.ts";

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
