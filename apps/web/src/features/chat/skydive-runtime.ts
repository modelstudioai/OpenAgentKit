import type { UseChatResult } from "@openagentkit/sdk/chat/hooks";
import { SkydiveInputSchema } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import type { SkyCommand, SkyEvent, SkyState } from "../../lib/host";
import { isSkydiveWorkspace, type LocalWorkspace } from "../../lib/local-tools";

type Request = (cmd: SkyCommand) => Promise<unknown>;

/** 只向语音通道报告递增代次。云端换轮不应让同一桌面的暂停指令失效，反之亦然。 */
export function createVoiceContext(read: () => { state: SkyState; props: { chat: UseChatResult } }) {
	let revision = 0;
	let desktop = "";
	let cloud = "";
	let deskSince = 0;
	let cloudSince = 0;
	let cloudUnconfirmed = false;
	const listeners = new Set<(context: number) => void>();
	function capture() {
		const before = revision;
		const { state, props } = read();
		const phase = ["running", "observing", "starting", "checking"].includes(state.phase) ? "running" : state.phase;
		const nextDesk = JSON.stringify([state.control, state.id, state.source, phase]);
		const turn = props.chat?.providerTurn;
		const active = turn?.status === "active" ? turn : undefined;
		cloudUnconfirmed = props.chat?.phase === "running" && !active?.inputEventId;
		const nextCloud = JSON.stringify({
			phase: props.chat?.phase,
			start: turn?.startEventId,
			previousEnd: active?.previousEndEventId,
			input: active?.inputEventId,
		});
		if (nextDesk !== desktop) {
			desktop = nextDesk;
			deskSince = ++revision;
		}
		if (nextCloud !== cloud) {
			cloud = nextCloud;
			cloudSince = ++revision;
		}
		if (before !== revision) for (const notify of listeners) notify(revision);
		return revision;
	}
	function watch(notify: (context: number) => void) {
		notify(capture());
		listeners.add(notify);
		return () => listeners.delete(notify);
	}
	function matches(name?: string, origin?: number) {
		const now = capture();
		if (name === "status") return true;
		const cloudCommand = name === "delegate" || name === "steer";
		if (cloudCommand && cloudUnconfirmed) return false;
		const since = cloudCommand ? cloudSince : deskSince;
		return origin !== undefined && origin >= since && origin <= now;
	}
	return { capture, matches, watch };
}

/** 主进程的每个推理 ID 独立取消。快速接管、恢复时不等待旧模型请求超时。 */
export function createVisionRequests(client: KitClient, session: string, request: Request) {
	const pending = new Map<string, AbortController>();
	function cancel(id: string) {
		pending.get(id)?.abort();
		pending.delete(id);
	}
	async function infer({ id, payload }: SkyEvent) {
		if (!id || pending.has(id)) return;
		const controller = new AbortController();
		const { signal } = controller;
		pending.set(id, controller);
		try {
			const input = SkydiveInputSchema.parse({ ...payload, op: "infer" });
			const result = await client.skydive(session, input, signal);
			if (!signal.aborted) await request({ op: "answer", id, value: result.choice });
		} catch (error) {
			if (signal.aborted) return;
			await request({ op: "answer", id }).catch(() => {});
			throw error;
		} finally {
			if (pending.get(id) === controller) pending.delete(id);
		}
	}
	return {
		infer,
		cancel,
		clear() {
			for (const id of pending.keys()) cancel(id);
		},
	};
}

/** 工具清单返回前也要能撤销委派。结束后不能让迟到的连接重新启用桌面目录。 */
export function createDelegation(local: LocalWorkspace) {
	let connecting: symbol | undefined;
	function disconnect() {
		const snapshot = local.controller.getSnapshot();
		const cancel = isSkydiveWorkspace(snapshot) || (!!connecting && !snapshot.connected);
		connecting = undefined;
		if (cancel) local.disconnect();
	}
	async function enable(attempt: symbol) {
		const connected = await local.connect("", "", "skydive");
		if (attempt !== connecting) return;
		if (!connected) throw Error();
		const ids = local.controller.getSnapshot().tools.map((tool) => tool.id);
		if (!ids.length || ids.some((id) => !id.startsWith("skydive_"))) throw Error();
		// 桌面任务始终由主进程按当前共享目标确认，不建立通用工具自动授权。
		await local.controller.enable(ids, false);
	}
	async function toggle() {
		const state = local.controller.getSnapshot();
		if (isSkydiveWorkspace(state) || connecting) return disconnect();
		if (state.connected) throw Error();
		const attempt = Symbol();
		connecting = attempt;
		try {
			await enable(attempt);
		} catch (error) {
			if (attempt !== connecting) return;
			disconnect();
			throw error;
		} finally {
			if (attempt === connecting) connecting = undefined;
		}
	}
	return { toggle, disconnect };
}
