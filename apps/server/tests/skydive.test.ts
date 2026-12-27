import { SkydiveInputSchema } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import { skydiveGateway } from "../src/gateway/bailian/skydive.ts";

const socket = vi.hoisted(() => ({
	onmessage: undefined as ((value: { data: string }) => void) | undefined,
	sent: [] as string[],
	settings: {} as Record<string, unknown>,
	close: vi.fn(),
}));
vi.mock("undici", () => ({
	WebSocket: class {
		static OPEN = 1;
		readyState = 1;
		set onmessage(fn: typeof socket.onmessage) {
			socket.onmessage = fn;
		}
		send(text: string) {
			const event = JSON.parse(text);
			if (event.type === "session.update") socket.settings = event.session;
			socket.sent.push(event.type);
		}
		close() {
			socket.close();
		}
	},
}));
it("同一语音调用只派发一次，其他用户和会话不可消费，关闭后不再投递", async () => {
	const g = skydiveGateway({
		apiKey: "test",
		skydive: { apiKey: "test-voice", visionModel: "vision", realtimeModel: "voice" },
	});
	const event = (type: string, data: object = {}) => socket.onmessage?.({ data: JSON.stringify({ type, ...data }) });
	const opened = g.skydive("owner", "s", { op: "open" });
	event("session.created");
	expect(g.hasActiveVoice("owner", "s")).toBe(false);
	expect(socket.settings).toMatchObject({ modalities: ["text", "audio"] });
	expect(socket.settings).not.toHaveProperty("voice");
	event("session.updated");
	const { channel } = await opened;
	expect(g.hasActiveVoice("owner", "s")).toBe(true);
	expect(g.hasActiveVoice("other", "s")).toBe(false);
	expect(g.hasActiveVoice("owner", "other")).toBe(false);
	if (!channel) throw Error();
	const turn = { op: "exchange" as const, channel, audio: "AAAA", image: "AAAA" };
	const call = { call_id: "call", name: "desktop", arguments: JSON.stringify({ text: "点击表格" }) };
	event("response.function_call_arguments.done", call);
	event("response.function_call_arguments.done", call);
	await expect(g.skydive("other", "s", turn)).rejects.toThrow();
	await expect(g.skydive("owner", "other", turn)).rejects.toThrow();
	expect((await g.skydive("owner", "s", turn)).events).toEqual([
		{ id: "call", name: "desktop", value: "点击表格", type: "tool" },
	]);
	await g.skydive("owner", "s", { ...turn, results: [{ id: "call", text: "已受理" }] });
	expect(socket.sent).toEqual([
		"session.update",
		"input_audio_buffer.append",
		"input_image_buffer.append",
		"input_audio_buffer.append",
		"conversation.item.create",
		"response.create",
	]);
	await g.skydive("owner", "s", { op: "close", channel });
	expect(g.hasActiveVoice("owner", "s")).toBe(false);
	await expect(g.skydive("owner", "s", turn)).rejects.toThrow();
	expect(socket.close).toHaveBeenCalledTimes(1);
});
it("未开通不外发，视觉输入不能包含任意网络地址", async () => {
	const gateway = skydiveGateway({ apiKey: "unused" });
	await expect(gateway.skydive("member", "s", { op: "open" })).rejects.toThrow();
	expect(
		SkydiveInputSchema.safeParse({
			op: "infer",
			enable_thinking: false,
			messages: [
				{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.org/image.png" } }] },
			],
		}).success,
	).toBe(false);
});
