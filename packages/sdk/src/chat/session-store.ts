import { transformSessionEvent } from "../messages/merge.ts";
import type { ChatMessage, MessageStatus, MessageTransformer } from "../messages/types.ts";
import {
	type ArtifactDescriptor,
	type AttachmentRef,
	deriveApprovalState,
	type MessageFileAssociation,
	mergeChatEvent,
	type SessionEvent,
	snapshotFingerprint,
	stableEventId,
	type ToolApproval,
	type ToolApprovalsResponse,
	threadIdOf,
} from "../protocol/index.ts";
import { projectApprovalDisplay } from "./approval-display.ts";
import {
	attachmentParts,
	compareEventUpdates,
	type EventEntry as Entry,
	type OptimisticOverlay as Overlay,
	projectEvents,
	type TurnPhase,
	transportPosition,
} from "./projection.ts";
import type { ProviderTurn } from "./provider-turn.ts";

export type { TurnPhase } from "./projection.ts";
export type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting";
export type ChatToolApproval = Omit<ToolApproval, "status"> & {
	status: "pending" | "submitting" | "submitted" | "uncertain" | "stale";
};
export interface SessionStoreOptions {
	transformMessage?: MessageTransformer;
}
export interface SessionSnapshot {
	sessionId: string | null;
	providerStatus: string | null;
	/** 主会话最新一轮的 Provider 执行证据，与 UI 的乐观相位独立。 */
	providerTurn?: ProviderTurn | null;
	turnRunning: boolean;
	phase: TurnPhase;
	/** 本会话已中断的本机 Function 请求事件 ID。 */
	interruptedLocalRequests: readonly string[];
	connection: ConnectionState;
	/** 已收到完整首份历史（含空历史），不代表订阅就绪或允许发送。 */
	historyLoaded: boolean;
	canSend: boolean;
	messages: ChatMessage[];
	threads: Record<string, ChatMessage[]>;
	artifacts: ArtifactDescriptor[];
	approvals: ChatToolApproval[];
	lastEventId: string | null;
	lastCursor: string | null;
	streamError: { code: string; message: string } | null;
}

function empty(sessionId: string | null): SessionSnapshot {
	return {
		sessionId,
		providerStatus: null,
		providerTurn: null,
		turnRunning: false,
		phase: "idle",
		interruptedLocalRequests: [],
		connection: "disconnected",
		historyLoaded: false,
		canSend: false,
		messages: [],
		threads: {},
		artifacts: [],
		approvals: [],
		lastEventId: null,
		lastCursor: null,
		streamError: null,
	};
}
export interface SessionStore {
	subscribe(listener: () => void): () => void;
	getSnapshot(): SessionSnapshot;
	/** 用于跨 HTTP 快照校验，仅返回当前可见的生成中事件副本。 */
	getInProgressEvents?(): SessionEvent[];
	reset(sessionId: string | null): void;
	beginTurn(input: { text: string; clientMessageId?: string; attachments?: AttachmentRef[] }): {
		messageId: string;
		generation: number;
	};
	/** 会话详情的「消息↔附件」关联索引；刷新或重开后据此为历史用户气泡补附件分片。 */
	setMessageFiles(entries: MessageFileAssociation[]): void;
	acknowledgePending(messageId: string, eventIds: string[], generation: number): void;
	setPendingStatus(messageId: string, status: MessageStatus, generation: number): void;
	applyEvent(event: SessionEvent, cursor?: string): "applied" | "duplicate";
	beginReplay(): void;
	finishReplay(cursor?: string | null): void;
	setConnection(connection: ConnectionState): void;
	setApprovals(response: ToolApprovalsResponse): void;
	setApprovalStatus(batchId: string, callId: string, status: ChatToolApproval["status"]): void;
	markStopping(): void;
	clearStopping(): void;
	onStreamDone(): void;
	onStreamError(error: { code: string; message: string }): void;
	clearStreamError(): void;
	notify(): void;
	generation(): number;
}

const running = (phase: TurnPhase) => phase === "running" || phase === "requires_action" || phase === "stopping";
const approvalKey = (approval: Pick<ToolApproval, "batch_id" | "call_id">) =>
	JSON.stringify([approval.batch_id, approval.call_id]);

/** 私有有序 ledger 持有 SDK 快照；UI 是可重建投影，乐观消息保存在独立 overlay。 */
export function createSessionStore(
	initialSessionId: string | null = null,
	options: SessionStoreOptions = {},
): SessionStore {
	return createControllerStore(initialSessionId, options);
}

// 控制器可把归并后的事件交给子线程，避免状态帧丢失原文或线程归属。公开 Store 契约不变。
export function createControllerStore(initialSessionId: string | null, options: SessionStoreOptions) {
	const transformMessage = options.transformMessage ?? transformSessionEvent;
	let state = empty(initialSessionId);
	let generation = 0;
	let sequence = 0;
	let entries: Entry[] = [];
	let index = new Map<string, number>();
	let replay: Entry[] | null = null;
	let replayIndex = new Map<string, number>();
	let overlays: Overlay[] = [];
	let messageFiles = new Map<string, AttachmentRef[]>();
	let approvalOverride: ToolApprovalsResponse | null = null;
	const approvalStatuses = new Map<string, ChatToolApproval["status"]>();
	const listeners = new Set<() => void>();
	const emit = () => {
		for (const listener of listeners) listener();
	};
	const patch = (next: Partial<SessionSnapshot>) => {
		state = { ...state, ...next };
		state.turnRunning = running(state.phase);
		state.canSend =
			state.connection === "connected" &&
			!state.turnRunning &&
			!["terminated", "deleted", "archived"].includes(state.providerStatus ?? "");
		emit();
	};

	function project() {
		const projected = projectEvents(entries, overlays, transformMessage, messageFiles);
		const latestStatus = entries
			.filter((entry) => entry.event.type === "session_status" && !threadIdOf(entry.event))
			.sort((a, b) => compareEventUpdates(b, a))[0]?.event;
		const approvalState =
			approvalOverride ??
			deriveApprovalState(
				entries.map((entry) => entry.event),
				latestStatus,
			);
		const approvals = approvalState.requests.map((approval) => ({
			...approval,
			status:
				approval.status === "submitted"
					? ("submitted" as const)
					: (approvalStatuses.get(approvalKey(approval)) ?? approval.status ?? "pending"),
		}));
		const messages = projectApprovalDisplay(projected.messages, entries, approvals);
		let phase = approvalState.requires_action ? ("requires_action" as const) : projected.phase;
		if (state.phase === "stopping" && running(phase)) phase = "stopping";
		const ids = projected.interruptedLocalRequests;
		const previous = state.interruptedLocalRequests;
		const interruptedLocalRequests =
			ids.length === previous.length && ids.every((id, i) => id === previous[i]) ? previous : ids;
		patch({ ...projected, messages, approvals, phase, interruptedLocalRequests });
	}
	function observeEntry(
		identity: string,
		event: SessionEvent,
		known: Entry | undefined,
		transport: Entry["transport"],
	): Entry {
		const updated =
			known && snapshotFingerprint(known.event) === snapshotFingerprint(event) ? known.updated : ++sequence;
		return {
			identity,
			event,
			sequence: known?.sequence ?? updated,
			updated,
			transport,
			firstTransport: known?.firstTransport ?? transport,
		};
	}
	// 重建仅恢复同一 ID 的消息，状态及审批仍由新一轮回放提供。
	function replayBase(known: Entry | undefined, event: SessionEvent, previous?: SessionEvent) {
		if (previous) return previous;
		if (known?.event.metadata?.event_status === "completed" && event.metadata?.event_status === "in_progress")
			return known.event;
		return event.type === "message" || event.type === "reasoning" ? known?.event : undefined;
	}
	function upsert(target: Entry[], targetIndex: Map<string, number>, event: SessionEvent, cursor?: string) {
		const identity = event.event_id || (cursor ? `transport:${cursor}` : stableEventId(event));
		const position = targetIndex.get(identity);
		const previousEntry = position === undefined ? undefined : target[position];
		const known = previousEntry ?? (target === replay ? entries[index.get(identity) ?? -1] : undefined);
		const previous = previousEntry?.event;
		const next = mergeChatEvent(replayBase(known, event, previous), structuredClone(event));
		if (previous === next) return { event: next, changed: false };
		const transport = transportPosition(cursor) ?? previousEntry?.transport;
		const entry = observeEntry(identity, next, known, transport);
		if (position === undefined) {
			targetIndex.set(identity, target.length);
			target.push(entry);
		} else target[position] = entry;
		return { event: next, changed: true };
	}

	return {
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		getSnapshot: () => state,
		getInProgressEvents: () =>
			entries
				.filter(({ event }) => event.event_id && event.metadata?.event_status === "in_progress")
				.map(({ event }) => structuredClone(event)),
		reset(sessionId) {
			generation++;
			entries = [];
			index.clear();
			replay = null;
			replayIndex.clear();
			overlays = [];
			messageFiles = new Map();
			approvalOverride = null;
			approvalStatuses.clear();
			state = empty(sessionId);
			emit();
		},
		beginTurn({ text, clientMessageId, attachments }) {
			generation++;
			const message: ChatMessage = {
				id: `optimistic:${generation}:${Math.random().toString(36).slice(2)}`,
				role: "user",
				parts: [...attachmentParts(attachments ?? []), { type: "text", text }],
				status: "pending",
				clientMessageId,
			};
			overlays.push({
				message,
				generation,
				after: entries.length,
				sequence: ++sequence,
				providerEventIds: new Set(),
				knownUserIds: new Set(entries.filter((entry) => entry.event.role === "user").map((entry) => entry.identity)),
			});
			project();
			return { messageId: message.id, generation };
		},
		acknowledgePending(messageId, eventIds, gen) {
			if (gen !== generation) return;
			const overlay = overlays.find((item) => item.message.id === messageId);
			if (!overlay) return;
			overlay.providerEventIds = new Set(eventIds);
			project();
		},
		setPendingStatus(messageId, status, gen) {
			if (gen !== generation) return;
			const overlay = overlays.find((item) => item.message.id === messageId);
			if (!overlay) return;
			overlay.message = { ...overlay.message, status };
			project();
		},
		setMessageFiles(entries) {
			const map = new Map<string, AttachmentRef[]>();
			for (const entry of entries)
				for (const eventId of entry.event_ids) {
					const files = map.get(eventId);
					map.set(eventId, files ? [...files, ...entry.files] : entry.files);
				}
			messageFiles = map;
			project();
		},
		applyEvent(event, cursor?: string, observe?: (merged: SessionEvent) => void) {
			const { changed, event: merged } = upsert(replay ?? entries, replay ? replayIndex : index, event, cursor);
			observe?.(merged);
			if (cursor && !replay && cursor !== state.lastCursor) {
				state = { ...state, lastCursor: cursor };
				// 实时流追平历史前，正文可能未变。同步新游标，无需重新计算消息或审批状态。
				if (!changed) emit();
			}
			if (!changed) return "duplicate";
			approvalOverride = null;
			if (!replay) project();
			return "applied";
		},
		beginReplay() {
			replay = [];
			replayIndex = new Map();
		},
		finishReplay(cursor) {
			if (replay) {
				entries = replay;
				index = replayIndex;
				replay = null;
				replayIndex = new Map();
				approvalOverride = null;
			}
			state = { ...state, historyLoaded: true, lastCursor: cursor === undefined ? state.lastCursor : cursor };
			project();
		},
		setConnection(connection) {
			patch({ connection });
		},
		setApprovals(response) {
			approvalOverride = response;
			project();
		},
		setApprovalStatus(batchId, callId, status) {
			approvalStatuses.set(approvalKey({ batch_id: batchId, call_id: callId }), status);
			project();
		},
		markStopping() {
			patch({ phase: "stopping" });
		},
		clearStopping() {
			state = { ...state, phase: "running" };
			project();
		},
		onStreamDone() {
			patch({ connection: "disconnected" });
		},
		onStreamError(streamError) {
			patch({ streamError });
		},
		clearStreamError() {
			if (state.streamError) patch({ streamError: null });
		},
		notify() {
			state = { ...state };
			emit();
		},
		generation: () => generation,
	} satisfies SessionStore;
}
export { ensureAssistant } from "../messages/merge.ts";
