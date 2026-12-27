import { type SkydiveInput, SkydiveInputSchema } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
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

it("独立共享低频发帧，不开启麦克风或执行语音工具，结束时取消迟到帧", async () => {
	vi.useFakeTimers();
	const { options, sent, skydive } = setup();
	const media = createSkydiveMedia(options);
	media.share(true);
	await vi.advanceTimersByTimeAsync(1800);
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
