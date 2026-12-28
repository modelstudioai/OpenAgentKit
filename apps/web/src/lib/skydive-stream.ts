import { KitError, type SkydiveResult } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import type { SkyCommand } from "./host";

export type RealtimeEvent = NonNullable<SkydiveResult["events"]>[number];

interface StreamOptions {
	client: KitClient;
	session: string;
	request: (command: SkyCommand) => Promise<unknown>;
	onEvent: (event: RealtimeEvent) => void;
	onFailure: (reason?: "reconnect") => void;
	onScreenError: () => void;
	onScreenReady?: () => void;
}

// 每个工作线程消息是一个 PCM 块。只对合并后的字节流编码一次，避免分块的 Base64 填充符截断接收端。
function encodeAudio(packets: Uint8Array[]) {
	return btoa(packets.map((packet) => String.fromCharCode(...packet)).join(""));
}

function exchangeFailure(error: unknown) {
	const details = error instanceof KitError ? error.details : undefined;
	if (details && typeof details === "object" && "reason" in details && details.reason === "voice_reconnect_required")
		return "reconnect";
}

/** 每次只管理一条实时连接。纯画面连接不执行工具调用，开启语音时由宿主更换连接。 */
export function createSkydiveStream(options: StreamOptions) {
	const { client, session } = options;
	const controller = new AbortController();
	const { signal } = controller;
	const audio: { bytes: Uint8Array; context?: number }[] = [];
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
	async function open(screenOnly: boolean) {
		const data = await client.skydive(
			session,
			{ op: "open", screen_only: screenOnly, defer_activation: !screenOnly },
			signal,
		);
		if (!data.channel) throw Error("实时连接不可用");
		if (signal.aborted) close(data.channel);
		signal.throwIfAborted();
		channel = data.channel;
		return channel;
	}
	function ready(screenOnly: boolean) {
		opening ??= open(screenOnly);
		return opening;
	}
	function fail(reason?: "reconnect") {
		if (signal.aborted) return;
		stop();
		options.onFailure(reason);
	}
	function receive(response: SkydiveResult, audioSent: boolean) {
		if (!voice || !audioSent || signal.aborted) return;
		for (const event of response.events ?? []) options.onEvent(event);
	}
	// 网络慢时缓存中可能同时有接管前后的音频，不把两个控制代次合成同一包。
	function takeAudio() {
		const context_id = audio[0]?.context;
		const end = audio.findIndex((packet) => packet.context !== context_id);
		const packets = audio.splice(0, end < 0 ? audio.length : end);
		return { audio: packets.length ? encodeAudio(packets.map((p) => p.bytes)) : undefined, context_id };
	}
	async function exchange() {
		if (sending || signal.aborted) return;
		sending = true;
		try {
			const key = await ready(!voice);
			signal.throwIfAborted();
			if (!frame && !audio.length) return;
			const image = frame;
			const source = screen;
			frame = undefined;
			const chunk = takeAudio();
			const response = await client.skydive(
				session,
				{ op: "exchange", channel: key, ...chunk, image, results: results.splice(0, 8) },
				signal,
			);
			if (image && source && !source.signal.aborted && !signal.aborted) options.onScreenReady?.();
			receive(response, !!chunk.audio);
		} catch (error) {
			fail(exchangeFailure(error));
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
			const key = await ready(false);
			signal.throwIfAborted();
			// 在打开麦克风的控制链之前确认通道。退出时即使确认回执未到也能按 ID 关闭。
			await client.skydive(session, { op: "exchange", channel: key }, signal);
			signal.throwIfAborted();
			voice = true;
		},
		push(data: Int16Array, context?: number) {
			if (!voice || signal.aborted) return;
			// 丢弃积压音频后原指令已不完整。关闭语音并恢复独立看屏，不等待在途响应。
			if (audio.length >= 20) return fail("reconnect");
			audio.push({
				bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
				context,
			});
			void exchange();
		},
		reply(id: string, text: string) {
			if (!signal.aborted) results.push({ id, text: text.slice(0, 4000) });
		},
	};
}
