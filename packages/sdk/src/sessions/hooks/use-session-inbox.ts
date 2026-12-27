import { useEffect, useRef, useState } from "react";
import { type Inbox, type InboxAction, KitError } from "../../protocol/index.ts";
import type { KitClient } from "../../providers/kit/client.ts";

type Delivery = InboxAction | { delivery: "next_turn" | "steer"; text: string; skills?: string[] };
const isQueued = (input: Delivery) => "delivery" in input && input.delivery === "next_turn";
function queueRejected(input: Delivery, error: unknown) {
	if (!isQueued(input) || !(error instanceof KitError)) return false;
	const { details } = error;
	return (
		error.code === "conflict" &&
		details !== null &&
		typeof details === "object" &&
		"reason" in details &&
		details.reason === "inbox_turn_running"
	);
}

async function deliver(client: KitClient, id: string, input: Delivery) {
	if ("delivery" in input) {
		const reply = await client.sendMessage(id, { ...input, client_message_id: crypto.randomUUID() });
		if (!reply.accepted || reply.session_id !== id || !reply.event_ids.length) throw new Error();
		return input.delivery === "steer" ? "sent" : "queued";
	}
	if (!(await client.updateInbox(id, input)).accepted) throw new Error();
	return input.action === "steer" ? "sent" : "changed";
}

/** 观察 Provider 等待队列。写入只发一次，刷新与跨会话回调都不重提写请求。 */
export function useSessionInbox(client: KitClient, id: string | null, running: boolean) {
	const [state, setState] = useState<{ id: string; items: Inbox["items"]; failed: boolean }>();
	const [busy, setBusy] = useState(false);
	const [blockedId, blockQueue] = useState<string | null>(null);
	const queueBlocked = running && id !== null && blockedId === id;
	const scope = useRef<{ id: string; refresh: (poll?: boolean) => void; writing: boolean } | null>(null);
	const [notice, setNotice] = useState<"sent" | "queued" | "error" | "changed" | null>(null);
	useEffect(() => {
		setBusy(false);
		setNotice(null);
		blockQueue(null);
		setState(undefined);
		if (!id || !client.supports("inbox")) return;
		let revision = 0;
		const controller = new AbortController();
		let reading = false;
		const refresh = (poll = false) => {
			if (poll && reading) return;
			reading = true;
			const rev = ++revision;
			client
				.inbox(id, controller.signal)
				.then(
					({ items }) => {
						if (!controller.signal.aborted && rev === revision) setState({ id, items, failed: false });
					},
					() => {
						if (!controller.signal.aborted && rev === revision)
							setState((s) => ({ id, items: s?.id === id ? s.items : [], failed: true }));
					},
				)
				.finally(() => {
					if (rev === revision) reading = false;
				});
		};
		scope.current = { id, refresh, writing: false };
		refresh();
		return () => {
			controller.abort();
			scope.current = null;
		};
	}, [client, id]);
	const items = state?.id === id ? state.items : [];
	useEffect(() => {
		if (!running && blockedId) blockQueue(null);
	}, [running, blockedId]);
	useEffect(() => {
		scope.current?.refresh(true);
		if (!running && !items.length) return;
		const timer = setInterval(() => scope.current?.refresh(true), 2500);
		return () => clearInterval(timer);
	}, [running, items.length]);
	// 成功提示只解释刚才的投递，不能在本轮收尾后继续显示“等待处理”。
	useEffect(() => {
		if (!notice || notice === "error") return;
		if (!running) {
			setNotice(null);
			return;
		}
		const timer = setTimeout(() => setNotice(null), 3500);
		return () => clearTimeout(timer);
	}, [notice, running]);
	async function submit(input: Delivery) {
		const current = scope.current;
		if (!current || current.id !== id || current.writing || (queueBlocked && isQueued(input))) return false;
		current.writing = true;
		setBusy(true);
		setNotice(null);
		const status = await deliver(client, current.id, input).catch((error: unknown) =>
			queueRejected(input, error) ? ("turnRunning" as const) : ("error" as const),
		);
		current.writing = false;
		if (current !== scope.current) return false;
		setBusy(false);
		current.refresh();
		if (status === "turnRunning") blockQueue(current.id);
		else setNotice(status);
		return status !== "error" && status !== "turnRunning";
	}
	return {
		items,
		busy,
		queueBlocked,
		notice: notice ?? (queueBlocked ? ("turnRunning" as const) : null),
		failed: state?.id === id && state.failed,
		submit,
		refresh: () => scope.current?.refresh(),
	};
}
