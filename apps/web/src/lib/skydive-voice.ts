import type { SkydiveResult } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import type { SkyCommand } from "./host";
import processor from "./skydive-audio.js?url";

type Event = NonNullable<SkydiveResult["events"]>[number];
interface Link {
	client: KitClient;
	session: string;
	request: (input: SkyCommand) => Promise<unknown>;
	invoke: (event: Event) => Promise<string>;
	onText: (value: string) => void;
	onReady: () => void;
	onFailure: () => void;
}

/** 每场协作只保留一条串行音频交换。退出先关设备，迟到的推理或工具结果不再投递。 */
export function startVoice(link: Link) {
	const control = new AbortController();
	const { client, session } = link;
	const { signal } = control;
	let media: MediaStream | undefined;
	let channel: string | undefined;
	let node: AudioWorkletNode | undefined;
	let next = 0,
		sending = false,
		capturing = false;
	const context = new AudioContext({ sampleRate: 16000 });
	const playing = new Set<AudioBufferSourceNode>();
	const audio: string[] = [];
	const results: Array<{ id: string; text: string }> = [];
	const seen = new Set<string>();
	let frame: string | undefined,
		timer: number | undefined,
		revision = 0;
	function silence() {
		for (const item of playing) item.stop();
		playing.clear();
		next = 0;
	}
	function stop() {
		if (signal.aborted) return;
		control.abort();
		clearInterval(timer);
		silence();
		node?.disconnect();
		node?.port.close();
		for (const track of media?.getTracks() ?? []) track.stop();
		void context.close();
		void link.request({ op: "mic", value: false }).catch(() => {});
		if (channel) void client.skydive(session, { channel, op: "close" }).catch(() => {});
	}
	function fail() {
		if (!signal.aborted) {
			stop();
			link.onFailure();
		}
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
		source.onended = () => {
			playing.delete(source);
			source.disconnect();
		};
		playing.add(source);
		next = Math.max(context.currentTime, next);
		source.start(next);
		next += buffer.duration;
	}
	function event(e: Event) {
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
				if (!signal.aborted) results.push({ id, text: text.slice(0, 4000) });
			});
	}
	async function pump() {
		if (!channel || sending || signal.aborted) return;
		sending = true;
		try {
			const image = frame;
			frame = undefined;
			const response = await client.skydive(
				session,
				{ op: "exchange", channel, audio: audio.splice(0).join(""), image, results: results.splice(0, 8) },
				signal,
			);
			if (!signal.aborted) for (const e of response.events ?? []) event(e);
		} catch {
			fail();
		} finally {
			sending = false;
		}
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
		const data = await client.skydive(session, { op: "open" }, signal);
		if (!data.channel) throw Error("实时连接不可用");
		channel = data.channel;
		if (signal.aborted) {
			void client.skydive(session, { channel, op: "close" }).catch(() => {});
			return;
		}
		node = new AudioWorkletNode(context, "kit-microphone");
		node.port.onmessage = ({ data }: { data: Int16Array }) => {
			if (signal.aborted) return;
			if (audio.length > 20) return fail();
			audio.push(btoa(String.fromCharCode(...new Uint8Array(data.buffer))));
			void pump();
		};
		context.createMediaStreamSource(media).connect(node);
		node.connect(context.destination);
		link.onReady();
		timer = window.setInterval(async () => {
			if (capturing || signal.aborted) return;
			capturing = true;
			try {
				const before = revision;
				const image = await link.request({ op: "frame" });
				if (before === revision && !signal.aborted && typeof image === "string") frame = image;
			} catch {
				fail();
			} finally {
				capturing = false;
			}
		}, 1100);
	}
	void open().catch(fail);
	return {
		stop,
		clearFrame: () => {
			revision++;
			frame = undefined;
		},
	};
}
