import { AbortScope } from "../internal/abort-scope.ts";
import { isTerminalSessionStatus, type KitError } from "../protocol/index.ts";
import type { ChatProvider } from "../providers/contract.ts";
import { accessError } from "./access-error.ts";
import type { SessionSnapshot } from "./session-store.ts";

export const SILENCE_MS = 15_000;
const SEND_GUARD_MS = 8_000;

/** 只在生成停滞、快照冲突或异常重连时核对。状态只触发读回历史，不能直接结束回合。 */
export function watchRemoteStatus(
	client: ChatProvider,
	sessionId: string,
	snapshot: () => SessionSnapshot,
	refresh: () => void,
	denied: (error: KitError) => void,
) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let request: AbortScope | undefined;
	let revision = 0;
	let nextProbe = 0;
	let guardUntil = 0;
	let silentAt = 0;
	let abnormal = false;

	function running() {
		const phase = snapshot().phase;
		return phase === "running" || phase === "stopping";
	}
	function shouldRefresh(observed: number, status: string | undefined) {
		return observed === revision && running() && Date.now() >= guardUntil && isTerminalSessionStatus(status);
	}
	function schedule() {
		clearTimeout(timer);
		if (!client.readRemoteStatus || !client.listEvents || request || (!abnormal && !running())) return;
		const due = Math.max(abnormal ? 0 : silentAt, nextProbe, guardUntil);
		timer = setTimeout(() => void probe(), Math.max(0, due - Date.now()));
	}
	async function probe() {
		if (!client.readRemoteStatus || (!abnormal && !running())) return;
		const observed = revision;
		const scope = new AbortScope();
		request = scope;
		nextProbe = Date.now() + SILENCE_MS;
		const timeout = setTimeout(() => scope.fail(), SILENCE_MS);
		try {
			const status = await scope.wait(client.readRemoteStatus(sessionId, scope.signal));
			if (shouldRefresh(observed, status)) refresh();
		} catch (error) {
			const failure = accessError(error);
			if (failure && !scope.signal.aborted) denied(failure);
		} finally {
			clearTimeout(timeout);
			scope.dispose();
			if (request === scope) {
				request = undefined;
				schedule();
			}
		}
	}

	return {
		progress(sent = false) {
			revision++;
			abnormal = false;
			silentAt = Date.now() + SILENCE_MS;
			if (sent) guardUntil = Date.now() + SEND_GUARD_MS;
			schedule();
		},
		anomaly() {
			abnormal = true;
			schedule();
		},
		cancel() {
			revision++;
			clearTimeout(timer);
			request?.dispose();
			request = undefined;
		},
	};
}
