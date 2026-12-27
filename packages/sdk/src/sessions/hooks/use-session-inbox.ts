import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Inbox, type InboxAction, KitError } from "../../protocol/index.ts";
import type { KitClient } from "../../providers/kit/client.ts";
import { type QuotaExceededDetails, readQuotaExceeded } from "../../usage/quota.ts";

type Delivery = InboxAction | { delivery: "next_turn" | "steer"; text: string; skills?: string[] };
type DeliveryResult = "sent" | "queued" | "changed" | "turnUnconfirmed";
type InboxOptions = {
	/** 主轮初次 running 事件 ID。对同一输入的延迟回调保留提交时的目标。 */
	expectedTurnId?: string;
	/** 主轮之前的终态 ID，已确认首轮传 null，未核实时只允许排队、编辑和撤回。 */
	expectedTurnBoundary?: string | null;
	/** 活动轮用户输入的 Provider 事件 ID。null 表示无法核实，省略兼容旧调用方。 */
	expectedTurnInputId?: string | null;
	connected?: boolean;
	quotaBlocked?: boolean;
	onQuotaExceeded?: (details: QuotaExceededDetails) => void;
};
type Scope = {
	client: KitClient;
	id: string;
	writing: boolean;
	refresh?: (poll?: boolean) => void;
};
const isSteer = (input: Delivery) => ("delivery" in input ? input.delivery : input.action) === "steer";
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

// HTTP 私有部署的浏览器可能没有 randomUUID。这里只生成本次投递的去重标识。
function messageId() {
	if (crypto.randomUUID) return crypto.randomUUID();
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return `cm_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

async function deliver(client: KitClient, id: string, input: Delivery, options: InboxOptions): Promise<DeliveryResult> {
	const target = {
		expected_turn_id: options.expectedTurnId,
		expected_turn_boundary: options.expectedTurnBoundary,
		expected_turn_input_id: options.expectedTurnInputId ?? undefined,
	};
	if ("delivery" in input) {
		const reply = await client.sendMessage(id, {
			...input,
			...(input.delivery === "steer" && target),
			client_message_id: messageId(),
		});
		if (!reply.accepted || reply.session_id !== id || !reply.event_ids.length) throw new Error();
		if (reply.turn_unconfirmed) return "turnUnconfirmed";
		return input.delivery === "steer" ? "sent" : "queued";
	}
	const action = input.action === "steer" ? { ...input, ...target } : input;
	const reply = await client.updateInbox(id, action);
	if (!reply.accepted) throw new Error();
	if (reply.turn_unconfirmed) return "turnUnconfirmed";
	return input.action === "steer" ? "sent" : "changed";
}

/** 观察 Provider 等待队列。写入只发一次，刷新与跨会话回调都不重提写请求。 */
export function useSessionInbox(client: KitClient, id: string | null, running: boolean, options: InboxOptions = {}) {
	const { connected = true, quotaBlocked, onQuotaExceeded } = options;
	const [state, setState] = useState<{ id: string; items: Inbox["items"]; failed: boolean }>();
	const [busy, setBusy] = useState(false);
	const [blockedId, blockQueue] = useState<string | null>(null);
	const queueBlocked = running && id !== null && blockedId === id;
	const steerReady =
		running &&
		!!options.expectedTurnId &&
		options.expectedTurnBoundary !== undefined &&
		options.expectedTurnInputId !== null;
	const scope = useRef<Scope | null>(null);
	const online = useRef(connected);
	useLayoutEffect(() => {
		online.current = connected;
	}, [connected]);
	const [notice, setNotice] = useState<DeliveryResult | "error" | null>(null);
	// SSE 暂断仅暂停读取和新操作。已发出的 HTTP 写入仍由原身份、原会话核对回执。
	useLayoutEffect(() => {
		setBusy(false);
		setNotice(null);
		blockQueue(null);
		setState(undefined);
		if (!id || !client.supports("inbox")) return;
		scope.current = { client, id, writing: false };
		return () => {
			scope.current = null;
		};
	}, [client, id]);
	useEffect(() => {
		const current = scope.current;
		if (!connected || !current || !id) return;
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
		current.refresh = refresh;
		refresh();
		return () => {
			controller.abort();
			current.refresh = undefined;
		};
	}, [client, id, connected]);
	const items = state?.id === id ? state.items : [];
	useEffect(() => {
		if (connected && !running && blockedId) blockQueue(null);
	}, [connected, running, blockedId]);
	useEffect(() => {
		if (!connected) return;
		scope.current?.refresh?.(true);
		if (!running && !items.length) return;
		const timer = setInterval(() => scope.current?.refresh?.(true), 2500);
		return () => clearInterval(timer);
	}, [connected, running, items.length]);
	// 成功提示只解释刚才的投递，不能在本轮收尾后继续显示“等待处理”。
	useEffect(() => {
		// 轮次未核实可能发生在刚刚切轮时。保留提示，直到用户再次操作或切换会话。
		if (!notice || notice === "error" || notice === "turnUnconfirmed") return;
		if (!running) {
			setNotice(null);
			return;
		}
		const timer = setTimeout(() => setNotice(null), 3500);
		return () => clearTimeout(timer);
	}, [notice, running]);
	function writableScope(input: Delivery) {
		const current = scope.current;
		if (!connected || !online.current || !current || current.client !== client || current.id !== id || current.writing)
			return;
		if (!steerReady && isSteer(input)) return;
		if (queueBlocked && isQueued(input)) return;
		if (quotaBlocked && ("delivery" in input || input.action === "steer")) return;
		return current;
	}
	function reject(input: Delivery, error: unknown) {
		const exceeded = readQuotaExceeded(error);
		if (exceeded && onQuotaExceeded) onQuotaExceeded(exceeded);
		else if (queueRejected(input, error)) blockQueue(id);
		else setNotice("error");
	}
	async function submit(input: Delivery) {
		const current = writableScope(input);
		if (!current) return false;
		current.writing = true;
		setBusy(true);
		setNotice(null);
		try {
			const status = await deliver(client, current.id, input, options);
			if (current !== scope.current) return false;
			setNotice(status);
			return true;
		} catch (error) {
			if (current === scope.current) reject(input, error);
			return false;
		} finally {
			if (current === scope.current) {
				current.writing = false;
				setBusy(false);
				current.refresh?.();
			}
		}
	}
	return {
		items,
		busy: busy || (!!id && !connected),
		queueBlocked,
		steerReady,
		notice: notice ?? (queueBlocked ? ("turnRunning" as const) : null),
		failed: state?.id === id && state.failed,
		submit,
		refresh: () => scope.current?.refresh?.(),
	};
}
