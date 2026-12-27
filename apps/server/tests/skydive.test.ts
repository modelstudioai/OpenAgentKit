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
it("语音起点和响应绑定原音频代次，换轮后收到旧参数时不会改挂到新任务", async () => {
	const g = skydiveGateway({
		apiKey: "test",
		skydive: { apiKey: "test-voice", visionModel: "vision", realtimeModel: "voice" },
	});
	const event = (type: string, data: object = {}) => socket.onmessage?.({ data: JSON.stringify({ type, ...data }) });
	const opened = g.skydive("owner", "s", { op: "open" });
	event("session.updated");
	const { channel } = await opened;
	if (!channel) throw Error();
	const exchange = (context_id: number) =>
		g.skydive("owner", "s", {
			op: "exchange",
			channel,
			context_id,
			audio: Buffer.alloc(3200).toString("base64"),
		});
	try {
		await exchange(1);
		await exchange(2);
		// 第一段的语音起点通知也可能在第二段音频已发送后抵达。
		for (const [id, audio_start_ms] of [
			["old", 80],
			["new", 130],
		] as const) {
			event("input_audio_buffer.speech_started", { audio_start_ms });
			event("response.created", { response: { id } });
		}
		const call = { name: "resume", arguments: JSON.stringify({ text: "继续" }) };
		event("response.function_call_arguments.done", { ...call, response_id: "old", call_id: "a" });
		event("response.output_item.done", { response_id: "new", item: { ...call, type: "function_call", call_id: "b" } });
		event("input_audio_buffer.speech_started");
		event("response.function_call_arguments.done", { ...call, call_id: "ambiguous" });
		const tools = (await exchange(3)).events?.filter((item) => item.type === "tool");
		expect(tools?.map((item) => [item.id, item.context_id])).toEqual([
			["a", 1],
			["b", 2],
			["ambiguous", undefined],
		]);
	} finally {
		await g.skydive("owner", "s", { op: "close", channel });
	}
});

it("工具续答与新语音重叠时均不执行控制，下一句独立口令可恢复", async () => {
	const g = skydiveGateway({
		apiKey: "test",
		skydive: { apiKey: "test", visionModel: "vision", realtimeModel: "voice" },
	});
	const event = (type: string, data: object = {}) => socket.onmessage?.({ data: JSON.stringify({ type, ...data }) });
	const opened = g.skydive("owner", "s", { op: "open" });
	event("session.updated");
	const { channel } = await opened;
	if (!channel) throw Error();
	const exchange = (context_id: number, results?: { id: string; text: string }[]) =>
		g.skydive("owner", "s", {
			op: "exchange",
			channel,
			context_id,
			audio: Buffer.alloc(3200).toString("base64"),
			results,
		});
	const call = (id: string, name = "resume") => {
		event("response.created", { response: { id } });
		event("response.function_call_arguments.done", {
			response_id: id,
			call_id: id,
			name,
			arguments: JSON.stringify({ text: "继续" }),
		});
	};
	try {
		await exchange(1);
		event("input_audio_buffer.speech_started", { audio_start_ms: 10 });
		call("a", "status");
		await exchange(2);
		event("input_audio_buffer.speech_started", { audio_start_ms: 120 });
		await exchange(2, [{ id: "a", text: "A 暂停" }]);
		expect(socket.sent.at(-1)).toBe("response.create");
		await exchange(3);
		call("overlap");
		// 先到的是第二句话的响应。第三句话已经起音，第一句话的工具续答才抵达。
		event("input_audio_buffer.speech_started", { audio_start_ms: 310 });
		call("continuation");
		call("third");
		const overlap = (await exchange(3)).events?.filter((e) => e.type === "tool");
		expect(overlap?.map((e) => [e.id, e.context_id])).toEqual([
			["overlap", undefined],
			["continuation", undefined],
			["third", undefined],
		]);
		event("input_audio_buffer.speech_started", { audio_start_ms: 410 });
		event("input_audio_buffer.speech_started", { audio_start_ms: 420 });
		call("first");
		call("second");
		event("input_audio_buffer.speech_started", { audio_start_ms: 480 });
		call("fresh");
		const tools = (await exchange(3)).events?.filter((e) => e.type === "tool");
		expect(tools?.map((e) => [e.id, e.context_id])).toEqual([
			["first", undefined],
			["second", undefined],
			["fresh", 3],
		]);
	} finally {
		g.closeSkydive();
	}
});

async function voiceFixture() {
	const gateway = skydiveGateway({
		apiKey: "test",
		skydive: { apiKey: "test", visionModel: "vision", realtimeModel: "voice" },
	});
	const event = (type: string, data: object = {}) => socket.onmessage?.({ data: JSON.stringify({ type, ...data }) });
	const open = async () => {
		const opened = gateway.skydive("owner", "s", { op: "open" });
		event("session.updated");
		const { channel } = await opened;
		if (!channel) throw Error();
		return (results?: { id: string; text: string }[]) =>
			gateway.skydive("owner", "s", {
				op: "exchange",
				channel,
				context_id: 9,
				audio: Buffer.alloc(3200).toString("base64"),
				results,
			});
	};
	const start = (id: string, item = id) =>
		event("input_audio_buffer.speech_started", { event_id: id, item_id: item, audio_start_ms: 10 });
	const response = (id: string) => event("response.created", { response: { id } });
	const call = (call_id: string, response_id?: string, name = "resume") =>
		event("response.function_call_arguments.done", { call_id, response_id, name, arguments: '{"text":"继续"}' });
	return { gateway, open, event, start, response, call, exchange: await open() };
}

it("工具分片缺少或混用响应身份时，旧续答不能借用最新口令", async () => {
	const { gateway, exchange, event, start, response, call } = await voiceFixture();
	try {
		await exchange();
		start("first");
		response("first");
		call("status", "first", "status");
		await exchange();
		await exchange([{ id: "status", text: "已暂停" }]);
		response("continuation");
		start("fresh");
		response("fresh");
		const item = (call_id: string) => ({
			call_id,
			name: "resume",
			type: "function_call",
			arguments: '{"text":"继续"}',
		});
		for (const [id, added, done] of [
			["old", "continuation", "continuation"],
			["missing", undefined, "continuation"],
			["mismatch", "fresh", "continuation"],
			["noDoneId", "fresh", undefined],
			["valid", "fresh", "fresh"],
		] as const) {
			event("response.output_item.added", { response_id: added, item: item(id) });
			event("response.output_item.done", { response_id: done, item: item(id) });
		}
		call("noId");
		const tools = (await exchange()).events?.filter((e) => e.type === "tool");
		expect(tools?.map((e) => [e.id, e.context_id])).toEqual([
			["old", undefined],
			["missing", undefined],
			["mismatch", undefined],
			["noDoneId", undefined],
			["valid", 9],
			["noId", undefined],
		]);
	} finally {
		gateway.closeSkydive();
	}
});

it("重复 VAD 起音只计一次，下一句独立口令仍可用", async () => {
	const { gateway, exchange, start, response, call } = await voiceFixture();
	try {
		await exchange();
		start("event", "item");
		start("event", "item");
		start("other-event", "item");
		response("r");
		call("a", "r");
		start("new");
		response("new");
		call("b", "new");
		expect((await exchange()).events?.map((e) => [e.type, e.context_id])).toEqual([
			["interrupt", undefined],
			["tool", 9],
			["interrupt", undefined],
			["tool", 9],
		]);
	} finally {
		gateway.closeSkydive();
	}
});

it("缺失响应持续无法核对时关闭旧通道，重新开启后只执行新口令", async () => {
	const { gateway, exchange, open, start, response, call } = await voiceFixture();
	try {
		await exchange();
		start("lost");
		for (const id of ["a", "b", "c"]) {
			start(id);
			response(id);
			call(id, id);
			if (id !== "c") expect((await exchange()).events?.find((e) => e.type === "tool")?.context_id).toBeUndefined();
		}
		// 旧响应可能赶在下一次 exchange 之前到齐，随后同一批中还有新口令。达到阈值后都不能复活旧通道。
		response("lost");
		start("late");
		response("late");
		call("late", "late");
		expect(gateway.hasActiveVoice("owner", "s")).toBe(false);
		await expect(exchange()).rejects.toMatchObject({
			code: "conflict",
			details: { reason: "voice_reconnect_required" },
		});
		expect(gateway.hasActiveVoice("owner", "s")).toBe(false);
		const fresh = await open();
		await fresh();
		start("new");
		response("new");
		call("new", "new");
		expect((await fresh()).events?.filter((e) => e.type === "tool")).toMatchObject([{ id: "new", context_id: 9 }]);
		await expect(exchange()).rejects.toThrow();
	} finally {
		gateway.closeSkydive();
	}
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

it("视觉推理取消后释放两个名额，可立即处理恢复时的新画面", async () => {
	const gateway = skydiveGateway({
		apiKey: "test",
		skydive: { apiKey: "test", visionModel: "vision", realtimeModel: "voice" },
	});
	const input = {
		op: "infer" as const,
		messages: [{ role: "user" as const, content: "PR test" }],
		enable_thinking: false,
	};
	const signals: AbortSignal[] = [];
	const pending = (_url: string, init: RequestInit) =>
		new Promise((_resolve, reject) => {
			const signal = init.signal!;
			signals.push(signal);
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
	const fetcher = vi
		.fn()
		.mockImplementationOnce(pending)
		.mockImplementationOnce(pending)
		.mockImplementation(async () => Response.json({ choices: [{ message: { content: "new frame" } }] }));
	vi.stubGlobal("fetch", fetcher);
	try {
		const controller = new AbortController();
		const old = [false, true].map((enable_thinking) =>
			gateway.skydive("u", "s", { ...input, enable_thinking }, controller.signal),
		);
		await expect(gateway.skydive("u", "s", input)).rejects.toMatchObject({ code: "rate_limited" });
		controller.abort();
		expect(signals.map((s) => s.aborted)).toEqual([true, true]);
		const previous = Promise.allSettled(old);
		const result = await Promise.all([gateway.skydive("u", "s", input), gateway.skydive("u", "s", input)]);
		expect((await previous).map((x) => x.status)).toEqual(["rejected", "rejected"]);
		expect(result.map((r) => r.choice?.message.content)).toEqual(["new frame", "new frame"]);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("语音开通回执未送达不授权，旧通道无法确认新连接", async () => {
	const g = skydiveGateway({
		apiKey: "test",
		skydive: { apiKey: "test", visionModel: "vision", realtimeModel: "voice" },
	});
	const open = async () => {
		const pending = g.skydive("u", "s", { op: "open", defer_activation: true });
		socket.onmessage?.({ data: JSON.stringify({ type: "session.updated" }) });
		return (await pending).channel!;
	};
	try {
		const old = await open();
		expect(g.hasActiveVoice("u", "s")).toBe(false);
		const channel = await open();
		await expect(g.skydive("u", "s", { op: "exchange", channel: old })).rejects.toThrow();
		expect(g.hasActiveVoice("u", "s")).toBe(false);
		await g.skydive("u", "s", { op: "exchange", channel });
		expect(g.hasActiveVoice("u", "s")).toBe(true);
		await g.skydive("u", "s", { op: "close", channel });
		expect(g.hasActiveVoice("u", "s")).toBe(false);
	} finally {
		g.closeSkydive();
	}
});

it("握手期间离开立即关闭，正常握手后关麦看屏只由服务端补静音", async () => {
	const g = skydiveGateway({
		apiKey: "test",
		skydive: { apiKey: "test", visionModel: "vision", realtimeModel: "voice" },
	});
	const controller = new AbortController();
	const pending = g.skydive("u", "s", { op: "open" }, controller.signal);
	controller.abort();
	await expect(pending).rejects.toMatchObject({ code: "provider_error" });
	expect(g.hasActiveVoice("u", "s")).toBe(false);
	const next = g.skydive("u", "s", { op: "open", screen_only: true });
	socket.onmessage?.({ data: JSON.stringify({ type: "session.updated" }) });
	const { channel } = await next;
	expect(g.hasActiveVoice("u", "s")).toBe(false);
	await expect(g.skydive("u", "s", { op: "exchange", channel: channel!, audio: "QUJD" })).rejects.toMatchObject({
		code: "provider_error",
	});
	socket.sent.length = 0;
	await g.skydive("u", "s", { op: "exchange", channel: channel!, image: "QUJD" });
	expect(socket.sent).toEqual(["input_audio_buffer.append", "input_image_buffer.append"]);
	g.closeSkydive();
});
