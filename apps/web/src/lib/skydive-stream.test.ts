import { type SkydiveInput, SkydiveInputSchema } from "@openagentkit/sdk/protocol";
import { createKitClient, type KitClient } from "@openagentkit/sdk/providers/kit";
import { afterEach, expect, it, vi } from "vitest";
import { createSkydiveStream } from "./skydive-stream";
import { createSkydiveMedia } from "./skydive-voice";

const channel = "9feee46c-8b20-4f04-8667-b709c2b4b699";
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
function setup() {
	const sent: Extract<SkydiveInput, { op: "exchange" }>[] = [];
	const skydive = vi.fn(async (_id: string, input: SkydiveInput) => {
		const parsed = SkydiveInputSchema.parse(input);
		if (parsed.op === "open") return { channel };
		if (parsed.op === "exchange") {
			if (!parsed.audio && !parsed.image) return {};
			sent.push(parsed);
			await new Promise((resolve) => setTimeout(resolve, 250));
			return { events: [{ type: "tool", id: "action", value: "task", name: "desktop" }] };
		}
		return {};
	});
	const request = vi.fn(async (): Promise<unknown> => "QUJD");
	const options = {
		client: { skydive } as unknown as KitClient,
		session: "s",
		request,
		onFailure: vi.fn(),
		onScreenError: vi.fn(),
		onEvent: vi.fn(),
		invoke: vi.fn(),
		onReady: vi.fn(),
		onText: vi.fn(),
	};
	return { options, sent, skydive };
}

it("录音块在采集中途换代时保留首样本的身份，后续完整块使用新代次", async () => {
	const packets: { pcm: Int16Array; context?: number }[] = [];
	type Processor = {
		port: { onmessage: (event: { data: number }) => void };
		process: (inputs: Float32Array[][]) => void;
	};
	let microphone!: Processor;
	vi.stubGlobal(
		"AudioWorkletProcessor",
		class {
			port = { postMessage: (data: (typeof packets)[number]) => packets.push(structuredClone(data)) };
		},
	);
	vi.stubGlobal("registerProcessor", (_name: string, Processor: new () => Processor) => {
		microphone = new Processor();
	});
	const modules = import.meta.glob("./skydive-audio.js");
	await modules["./skydive-audio.js"]!();
	const capture = (n: number) => microphone.process([[new Float32Array(n)]]);
	microphone.port.onmessage({ data: 1 });
	capture(800);
	microphone.port.onmessage({ data: 2 });
	capture(2400);
	expect(packets.map(({ context, pcm }) => [context, pcm.length])).toEqual([
		[1, 1600],
		[2, 1600],
	]);
});

it("慢交换累积的 PCM 仅编码一次，各分块不丢样本且按序抵达", async () => {
	vi.useFakeTimers();
	const { options, sent } = setup();
	const stream = createSkydiveStream(options);
	await stream.startAudio();
	for (const sample of [1, 2, 3, 4]) {
		stream.push(new Int16Array(1600).fill(sample));
		await vi.advanceTimersByTimeAsync(100);
	}
	await vi.advanceTimersByTimeAsync(650);
	const received = sent.map((x) => Buffer.from(x.audio!, "base64"));
	expect(received.map((b) => b.length)).toEqual([3200, 6400, 3200]);
	expect(Buffer.concat(received)).toEqual(
		Buffer.concat([1, 2, 3, 4].map((n) => Buffer.from(new Int16Array(1600).fill(n).buffer))),
	);
	expect(options.onFailure).not.toHaveBeenCalled();
	stream.stop();
});

it("在途交换期间收到的 PCM 按采集时的控制代次拆包，不能借用接管后的身份", async () => {
	vi.useFakeTimers();
	const { options, sent } = setup();
	const stream = createSkydiveStream(options);
	await stream.startAudio();
	stream.push(new Int16Array(1600), 1);
	await vi.advanceTimersByTimeAsync(5);
	stream.push(new Int16Array(1600), 1);
	stream.push(new Int16Array(1600), 2);
	stream.push(new Int16Array(1600), 2);
	await vi.advanceTimersByTimeAsync(800);
	expect(sent.map((x) => [x.context_id, Buffer.byteLength(x.audio!, "base64")])).toEqual([
		[1, 3200],
		[1, 3200],
		[2, 6400],
	]);
	stream.stop();
});

it("独立共享低频发帧，不开启麦克风或执行语音工具，结束时取消迟到帧", async () => {
	vi.useFakeTimers();
	const { options, sent, skydive } = setup();
	const media = createSkydiveMedia(options);
	media.share(true);
	await vi.advanceTimersByTimeAsync(1800);
	expect(skydive.mock.calls[0]?.[1]).toMatchObject({ op: "open", screen_only: true });
	expect(sent).toHaveLength(2);
	expect(sent.every((x) => x.image === "QUJD" && x.audio === undefined)).toBe(true);
	expect(options.request.mock.calls).toEqual([[{ op: "frame" }], [{ op: "frame" }]]);
	expect(options.invoke).not.toHaveBeenCalled();
	let finish!: () => void;
	options.request.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = () => resolve("RFVG");
			}),
	);
	await vi.advanceTimersByTimeAsync(450);
	media.share(false);
	finish();
	await vi.advanceTimersByTimeAsync(4000);
	expect(sent).toHaveLength(2);
	expect(skydive).toHaveBeenLastCalledWith("s", { op: "close", channel });
});

it.each(["open", "exchange"])("语音 %s 回执迟到时停止，未确认的通道不激活，已知通道单独关闭", async (waiting) => {
	const { options } = setup();
	let register!: () => void;
	let release!: () => void;
	const arrived = new Promise<void>((resolve) => {
		register = resolve;
	});
	const receipt = new Promise<void>((resolve) => {
		release = resolve;
	});
	const calls: SkydiveInput[] = [];
	const client = createKitClient({
		baseUrl: "https://test.invalid",
		fetchImpl: async (_url, init) => {
			const input = SkydiveInputSchema.parse(JSON.parse(String(init?.body)));
			calls.push(input);
			if (input.op === waiting) {
				register();
				await receipt;
			}
			return Response.json({ data: input.op === "open" ? { channel } : {} });
		},
	});
	const stream = createSkydiveStream({ ...options, client });
	const opening = expect(stream.startAudio()).rejects.toMatchObject({ name: "AbortError" });
	await arrived;
	stream.stop();
	release();
	await opening;
	expect(calls[0]).toMatchObject({ op: "open", defer_activation: true });
	expect(calls.slice(1)).toEqual(
		waiting === "open"
			? []
			: [
					{ op: "exchange", channel },
					{ op: "close", channel },
				],
	);
});

it("旧开通请求在结束后返回，只关闭通道，不发送旧图", async () => {
	vi.useFakeTimers();
	const { options, sent, skydive } = setup();
	let finish!: () => void;
	skydive.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = () => resolve({ channel });
			}),
	);
	const media = createSkydiveMedia(options);
	media.share(true);
	await vi.advanceTimersByTimeAsync(0);
	media.stop();
	finish();
	await vi.advanceTimersByTimeAsync(3000);
	expect(sent).toHaveLength(0);
	expect(skydive).toHaveBeenLastCalledWith("s", { op: "close", channel });
	expect(options.onScreenError).not.toHaveBeenCalled();
});

it("开麦换用新通道，画面阶段积压的工具事件不得由语音触发", async () => {
	vi.useFakeTimers();
	const { options, skydive } = setup();
	const voiceId = "4eb5f95a-d801-47e5-86c4-9fa371f90765";
	let active = channel;
	let audioPort!: { onmessage: (event: { data: { pcm: Int16Array } }) => void };
	skydive.mockImplementation(async (_id, input) => {
		if (input.op === "open") return { channel: active };
		if (input.op === "exchange" && input.audio && input.channel === channel)
			return { events: [{ type: "tool", id: "old", name: "desktop", value: "过期任务" }] };
		return {};
	});
	vi.stubGlobal("navigator", {
		mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [], getTracks: () => [] }) },
	});
	vi.stubGlobal(
		"AudioContext",
		class {
			async resume() {}
			async close() {}
			audioWorklet = { addModule: async () => {} };
			createMediaStreamSource() {
				return { connect: vi.fn() };
			}
		},
	);
	vi.stubGlobal(
		"AudioWorkletNode",
		class {
			port = { onmessage: vi.fn(), close: vi.fn() };
			constructor() {
				audioPort = this.port;
			}
			connect() {}
			disconnect() {}
		},
	);
	const media = createSkydiveMedia(options);
	media.share(true);
	await vi.advanceTimersByTimeAsync(200);
	active = voiceId;
	media.startVoice();
	await vi.advanceTimersByTimeAsync(0);
	audioPort.onmessage({ data: { pcm: new Int16Array(1600) } });
	await vi.advanceTimersByTimeAsync(100);
	expect(options.invoke).not.toHaveBeenCalled();
	expect(skydive.mock.calls.map(([, input]) => input.op)).toEqual([
		"open",
		"exchange",
		"close",
		"open",
		"exchange",
		"exchange",
	]);
	expect(skydive.mock.calls[3]?.[1]).toMatchObject({ op: "open", defer_activation: true });
	expect(skydive.mock.calls[4]?.[1]).toEqual({ channel: voiceId, op: "exchange" });
	expect(skydive.mock.calls[5]?.[1]).toMatchObject({ channel: voiceId, op: "exchange", audio: expect.any(String) });
	media.stop();
});
