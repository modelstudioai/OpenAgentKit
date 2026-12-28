import { transformSessionEvent } from "../messages/merge.ts";
import type { ChatMessage, MessageStatus, MessageTransformer } from "../messages/types.ts";
import { advancesDelivery, snapshotFingerprint } from "../protocol/event-snapshots.ts";
import { isInboxOnly, isMainTurnEnd } from "../protocol/events.ts";
import {
	type ArtifactDescriptor,
	type AttachmentRef,
	deriveApprovalState,
	type MessageFileAssociation,
	mergeEventSnapshots,
	type SessionEvent,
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
import { createTurnInputTracker, type ProviderTurn } from "./provider-turn.ts";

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
const approvalKey = (approval: Pick<ToolApproval, "batch_id" | "call_id" | "request_event_id">) =>
	JSON.stringify([approval.batch_id, approval.call_id, approval.request_event_id]);

function placeEntry(target: Entry[], index: Map<string, number>, entry: Entry, position?: number) {
	if (position !== undefined) {
		const previous = target[position]!.event;
		// pending 只占等待队列的位置。投递后按本帧落位，后续同 ID 更新仍在原位合并。
		if (!advancesDelivery(previous, entry.event) || isInboxOnly(entry.event)) {
			target[position] = entry;
			return;
		}
		target.splice(position, 1);
		for (let i = position; i < target.length; i++) index.set(target[i]!.identity, i);
	}
	index.set(entry.identity, target.length);
	target.push(entry);
}

/** 重放只拿到旧 pending 时，保留已观察的实际投递及其相对位置，不能让它插到前轮回复中。 */
function restoreDelivered(entries: Entry[], replay: Entry[], index: Map<string, number>) {
	let after = -1;
	for (const known of entries) {
		const at = index.get(known.identity);
		if (at === undefined) continue;
		if (!advancesDelivery(replay[at]!.event, known.event)) {
			after = at;
			continue;
		}
		replay.splice(at, 1);
		const position = Math.max(at, after);
		replay.splice(position, 0, known);
		for (let i = at; i <= position; i++) index.set(replay[i]!.identity, i);
		after = position;
	}
}

/** 私有有序 ledger 持有 SDK 快照；UI 是可重建投影，乐观消息保存在独立 overlay。 */
export function createSessionStore(
	initialSessionId: string | null = null,
	options: SessionStoreOptions = {},
): SessionStore {
	const transformMessage = options.transformMessage ?? transformSessionEvent;
	let state = empty(initialSessionId);
	let generation = 0;
	let sequence = 0;
	let stopping: { sequence: number; startEventId?: string } | undefined;
	let entries: Entry[] = [];
	let index = new Map<string, number>();
	let replay: Entry[] | null = null;
	let replayIndex = new Map<string, number>();
	let inputs = createTurnInputTracker();
	let replayInputs = createTurnInputTracker();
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

	function stoppedTurnEnded(providerTurn: ProviderTurn | null | undefined) {
		if (!stopping) return false;
		const { startEventId, sequence: requested } = stopping;
		const sameId = startEventId && providerTurn?.status === "active" && providerTurn.startEventId === startEventId;
		// 部分 Provider 用原 ID 更新运行快照。终态后才观察到的再次启动属于新轮。
		const start = sameId ? entries[index.get(startEventId) ?? -1] : undefined;
		return entries.some(
			(entry) =>
				entry.updated > requested && isMainTurnEnd(entry.event) && (!start || compareEventUpdates(start, entry) > 0),
		);
	}
	function project() {
		const { turnStart, ...projected } = projectEvents(
			entries,
			overlays,
			transformMessage,
			messageFiles,
			inputs.current().inputEventId,
		);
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
		const messages = projectApprovalDisplay(projected.messages, entries, approvals, turnStart);
		let phase = approvalState.requires_action ? ("requires_action" as const) : projected.phase;
		if (stopping) {
			if (!running(phase) || stoppedTurnEnded(projected.providerTurn)) stopping = undefined;
			else phase = "stopping";
		}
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
	function upsert(target: Entry[], targetIndex: Map<string, number>, event: SessionEvent, cursor?: string): boolean {
		const identity = event.event_id || (cursor ? `transport:${cursor}` : stableEventId(event));
		const position = targetIndex.get(identity);
		const previousEntry = position === undefined ? undefined : target[position];
		const previous = previousEntry?.event;
		const known = previousEntry ?? (target === replay ? entries[index.get(identity) ?? -1] : undefined);
		const next = mergeEventSnapshots(previous, structuredClone(event));
		if (previous === next) return false;
		const transport = transportPosition(cursor) ?? previousEntry?.transport;
		// reset 只重建 Provider 集合，不把已观察的历史提升为乐观发送之后的新状态。
		// 正文仍使用本次回放的权威快照；这里只继承相同身份的首次位置与未变化快照的观察次序。
		// 同 ID 终态可能被新 running 原位覆盖，先按实际观察顺序记录输入归属。
		if (target === replay) replayInputs.observe(next);
		else inputs.observe(next, true);
		const entry = observeEntry(identity, next, known, transport);
		placeEntry(target, targetIndex, entry, position);
		return true;
	}

	return {
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		getSnapshot: () => state,
		reset(sessionId) {
			generation++;
			stopping = undefined;
			entries = [];
			index.clear();
			replay = null;
			replayIndex.clear();
			inputs = createTurnInputTracker();
			replayInputs = createTurnInputTracker();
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
		applyEvent(event, cursor) {
			const changed = upsert(replay ?? entries, replay ? replayIndex : index, event, cursor);
			if (cursor && !replay) state = { ...state, lastCursor: cursor };
			if (!changed) return "duplicate";
			approvalOverride = null;
			if (!replay) project();
			return "applied";
		},
		beginReplay() {
			replayInputs = createTurnInputTracker();
			replay = [];
			replayIndex = new Map();
		},
		finishReplay(cursor) {
			if (replay) {
				restoreDelivered(entries, replay, replayIndex);
				inputs = replayInputs;
				entries = replay;
				index = replayIndex;
				replay = null;
				replayIndex = new Map();
				approvalOverride = null;
			}
			if (cursor !== undefined) state = { ...state, lastCursor: cursor };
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
			const current = state.approvals.find((approval) => approval.batch_id === batchId && approval.call_id === callId);
			if (!current) return;
			approvalStatuses.set(approvalKey(current), status);
			project();
		},
		markStopping() {
			stopping = {
				sequence,
				startEventId: state.providerTurn?.status === "active" ? state.providerTurn.startEventId : undefined,
			};
			patch({ phase: "stopping" });
		},
		clearStopping() {
			stopping = undefined;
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
	};
}
export { ensureAssistant } from "../messages/merge.ts";
