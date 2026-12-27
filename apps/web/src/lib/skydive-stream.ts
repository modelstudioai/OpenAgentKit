import type { SkydiveResult } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import type { SkyCommand } from "./host";

export type RealtimeEvent = NonNullable<SkydiveResult["events"]>[number];

interface StreamOptions {
	client: KitClient;
	session: string;
	request: (command: SkyCommand) => Promise<unknown>;
	onEvent: (event: RealtimeEvent) => void;
	onFailure: () => void;
	onScreenError: () => void;
}

// 每个工作线程消息是一个 PCM 块。只对合并后的字节流编码一次，避免分块的 Base64 填充符截断接收端。
function encodeAudio(packets: Uint8Array[]) {
	return btoa(packets.map((packet) => String.fromCharCode(...packet)).join(""));
}

/** 共享与麦克风复用一个实时连接。仅共享时不请求麦克风，也不执行模型产生的工具调用。 */
export function createSkydiveStream(options: StreamOptions) {
	const { client, session } = options;
	const controller = new AbortController();
	const { signal } = controller;
	const audio: Uint8Array[] = [];
	const results: { id: string; text: string }[] = [];
	let opening: Promise<string> | undefined;
	let channel: string | undefined;
	let frame: string | undefined;
	let screen: AbortController | undefined;
	let sending = false;
	let timer: ReturnType<typeof setInterval> | undefined;
	let voice = false;

	const close = (key: string) => void client.skydive(session, { op: "close", channel: key }).catch(() => {});
	function clearScreen() {
		clearInterval(timer);
		screen?.abort();
		screen = undefined;
		frame = undefined;
	}
	function stop() {
		if (signal.aborted) return;
		controller.abort();
		clearScreen();
		if (channel) close(channel);
	}
	async function open() {
		const data = await client.skydive(session, { op: "open" }, signal);
		if (!data.channel) throw Error("实时连接不可用");
		if (signal.aborted) close(data.channel);
		signal.throwIfAborted();
		channel = data.channel;
		return channel;
	}
	function ready() {
		opening ??= open();
		return opening;
	}
	function fail() {
		if (signal.aborted) return;
		stop();
		options.onFailure();
	}
	function receive(response: SkydiveResult, audioSent: boolean) {
		if (!voice || !audioSent || signal.aborted) return;
		for (const event of response.events ?? []) options.onEvent(event);
	}
	async function exchange() {
		if (sending || signal.aborted) return;
		sending = true;
		try {
			const key = await ready();
			signal.throwIfAborted();
			if (!frame && !audio.length) return;
			const image = frame;
			frame = undefined;
			const chunk = audio.length ? encodeAudio(audio.splice(0)) : undefined;
			const response = await client.skydive(
				session,
				{ op: "exchange", channel: key, audio: chunk, image, results: results.splice(0, 8) },
				signal,
			);
			receive(response, !!chunk);
		} catch {
			fail();
		} finally {
			sending = false;
			if (audio.length && !signal.aborted) void exchange();
		}
	}
	async function sample(watch: AbortSignal) {
		const value = await options.request({ op: "frame" });
		if (watch.aborted) return;
		frame = typeof value === "string" && value ? value : undefined;
		if (frame && !voice) void exchange();
	}
	function startScreen() {
		clearScreen();
		if (signal.aborted) return;
		const watch = new AbortController();
		screen = watch;
		let capturing = false;
		const capture = async () => {
			if (capturing || watch.signal.aborted) return;
			capturing = true;
			try {
				await sample(watch.signal);
			} catch {
				if (watch.signal.aborted) return;
				clearScreen();
				options.onScreenError();
			} finally {
				capturing = false;
			}
		};
		timer = setInterval(capture, 1_100);
		void capture();
	}
	return {
		startScreen,
		clearScreen,
		stop,
		async startAudio() {
			await ready();
			signal.throwIfAborted();
			voice = true;
		},
		push(data: Int16Array) {
			if (!voice || signal.aborted) return;
			if (audio.length >= 20) return fail();
			audio.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
			void exchange();
		},
		reply(id: string, text: string) {
			if (!signal.aborted) results.push({ id, text: text.slice(0, 4000) });
		},
	};
}
