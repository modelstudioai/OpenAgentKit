import type { KitClient } from "@openagentkit/sdk/providers/kit";
import type { SkyCommand } from "./host";
import processor from "./skydive-audio.js?url";
import { createSkydiveStream, type RealtimeEvent } from "./skydive-stream";

interface Link {
	client: KitClient;
	session: string;
	watchContext?: (notify: (context: number) => void) => () => void;
	request: (input: SkyCommand) => Promise<unknown>;
	invoke: (event: RealtimeEvent) => Promise<string>;
	onText: (value: string) => void;
	onReady: () => void;
	onFailure: (reason?: "reconnect") => void;
	onScreenError: () => void;
	onScreenReady?: () => void;
}

function microphone(link: Link, stream: ReturnType<typeof createSkydiveStream>, onFailure: () => void) {
	const control = new AbortController();
	const { signal } = control;
	let media: MediaStream | undefined;
	let node: AudioWorkletNode | undefined;
	let unwatch: (() => void) | undefined;
	const context = new AudioContext({ sampleRate: 16000 });
	let next = 0;
	const playing = new Set<AudioBufferSourceNode>();
	const seen = new Set<string>();
	function silence() {
		for (const item of playing) item.stop();
		playing.clear();
		next = 0;
	}
	function stop() {
		if (signal.aborted) return;
		control.abort();
		unwatch?.();
		silence();
		node?.disconnect();
		node?.port.close();
		for (const track of media?.getTracks() ?? []) track.stop();
		void context.close();
		void link.request({ op: "mic", value: false }).catch(() => {});
	}
	function fail() {
		if (signal.aborted) return;
		stop();
		onFailure();
	}
	function play(value: string) {
		const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
		const pcm = new Int16Array(bytes.buffer);
		const buffer = context.createBuffer(1, pcm.length, 24000);
		const floats = buffer.getChannelData(0);
		for (let i = 0; i < pcm.length; i++) floats[i] = pcm[i]! / 32768;
		const source = context.createBufferSource();
		source.buffer = buffer;
		source.connect(context.destination);
		source.onended = () => playing.delete(source);
		playing.add(source);
		next = Math.max(context.currentTime, next);
		source.start(next);
		next += buffer.duration;
	}
	function event(e: RealtimeEvent) {
		if (signal.aborted) return;
		if (e.type === "audio") play(e.value);
		if (e.type === "interrupt") silence();
		if (e.type === "text") link.onText(e.value);
		const id = e.id;
		if (e.type !== "tool" || !id || seen.has(id)) return;
		seen.add(id);
		void link
			.invoke(e)
			.catch(() => "操作未确认，请核对当前状态，不要自动重试")
			.then((text) => {
				if (!signal.aborted) stream.reply(id, text);
			});
	}
	async function open() {
		await context.resume();
		signal.throwIfAborted();
		await link.request({ op: "mic", value: true });
		signal.throwIfAborted();
		media = await navigator.mediaDevices.getUserMedia({
			audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
		});
		if (signal.aborted) {
			for (const track of media.getTracks()) track.stop();
			return;
		}
		media.getAudioTracks()[0]?.addEventListener("ended", fail);
		await context.audioWorklet.addModule(processor);
		signal.throwIfAborted();
		await stream.startAudio();
		signal.throwIfAborted();
		node = new AudioWorkletNode(context, "kit-microphone");
		const { port } = node;
		unwatch = link.watchContext?.((revision) => port.postMessage(revision));
		port.onmessage = ({ data }: { data: { pcm: Int16Array; context?: number } }) => {
			if (!signal.aborted) stream.push(data.pcm, data.context);
		};
		context.createMediaStreamSource(media).connect(node);
		node.connect(context.destination);
		link.onReady();
	}
	void open().catch(fail);
	return { stop, event };
}

export function createSkydiveMedia(link: Link) {
	let mic: ReturnType<typeof microphone> | undefined;
	let stream: ReturnType<typeof createSkydiveStream> | undefined;
	let sharing = false;
	let listening = false;
	function stop() {
		listening = false;
		mic?.stop();
		mic = undefined;
		stream?.stop();
		stream = undefined;
	}
	function ensureStream() {
		stream ??= createSkydiveStream({
			...link,
			onEvent: (event) => mic?.event(event),
			onFailure: (reason) => {
				const listening = !!mic;
				stop();
				if (listening) link.onFailure(reason);
				if (sharing && listening && reason === "reconnect") ensureStream().startScreen();
				else if (sharing) link.onScreenError();
			},
		});
		return stream;
	}
	function stopVoice() {
		if (!mic) return;
		// 结束语音轮并丢弃迟到的工具事件。保留用户独立选择的画面。
		stop();
		if (sharing) ensureStream().startScreen();
	}
	return {
		startVoice() {
			if (mic) return;
			// 纯画面连接中可能还有未消费的模型事件。开麦时新建通道，不让旧事件进入语音工具链。
			stop();
			const voice = ensureStream();
			const onReady = () => {
				listening = true;
				if (sharing) voice.startScreen();
				link.onReady();
			};
			const failed = () => {
				stop();
				if (sharing) ensureStream().startScreen();
				link.onFailure();
			};
			try {
				mic = microphone({ ...link, onReady }, voice, failed);
			} catch {
				failed();
			}
		},
		stopVoice,
		share(enabled: boolean) {
			sharing = enabled;
			if (sharing && (!mic || listening)) ensureStream().startScreen();
			else if (mic) stream?.clearScreen();
			else stop();
		},
		stop() {
			sharing = false;
			stop();
		},
	};
}
