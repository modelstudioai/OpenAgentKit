import { KitError, LocalFileMutationSchema, type SessionEvent } from "@openagentkit/sdk/protocol";
import { z } from "zod";

export const agentsId = z
	.string()
	.min(1)
	.max(256)
	.refine((id) => id !== "." && id !== "..");

const textPart = z.object({ type: z.string(), text: z.string().optional() });

export const agentsItem = z.object({
	id: agentsId,
	turn_id: agentsId,
	type: z.string(),
	role: z.enum(["user", "assistant"]).optional(),
	status: z.string().nullable().optional(),
	content: z.array(textPart).nullable().optional(),
	summary: z.array(textPart).nullable().optional(),
	call_id: agentsId.nullish(),
	name: z.string().nullish(),
	arguments: z.unknown().optional(),
	output: z.unknown().optional(),
	error: z.unknown().optional(),
});

export const agentsTurn = z.object({
	id: agentsId,
	session_id: agentsId.optional(),
	subagent_id: agentsId.nullable().optional(),
	status: z.enum(["queued", "in_progress", "waiting", "completed", "failed", "cancelled"]),
});

export type AgentsItem = z.infer<typeof agentsItem>;
export type AgentsTurn = z.infer<typeof agentsTurn>;
export const agentsTurnEnded = (turn: AgentsTurn) =>
	turn.status === "completed" || turn.status === "failed" || turn.status === "cancelled";

export function upstreamProtocolError() {
	return new KitError("provider_error", "Agents API 响应与对话协议不兼容");
}

export function toAgentsTurnEvent(turn: AgentsTurn): SessionEvent {
	const status =
		turn.status === "failed" ? "failed" : agentsTurnEnded(turn) || turn.status === "waiting" ? "idle" : "running";
	const reason =
		turn.status === "waiting" ? "requires_action" : turn.status === "cancelled" ? "interrupted" : undefined;
	return {
		event_id: turn.id,
		type: "session_status",
		metadata: {
			status,
			turn_id: turn.id,
			event_status: agentsTurnEnded(turn) ? "completed" : "in_progress",
			stop_reason: reason ? { type: reason } : null,
		},
	};
}

const mutationName = z.enum(["local_write", "local_edit", "kit_local_write", "kit_local_edit"]);
const version = LocalFileMutationSchema.pick({ path: true, revision: true });
const mutationOutput = z.tuple([z.object({ type: z.literal("input_text"), text: z.string().max(128 * 1024) })]);

function mutationReceipt(output: unknown) {
	const content = mutationOutput.safeParse(output);
	if (!content.success) return;
	let raw: unknown;
	try {
		raw = JSON.parse(content.data[0].text);
	} catch {
		return;
	}
	const label = z.object({ tool_name: mutationName }).safeParse(raw);
	// 新回执自带工具名。旧回执只有版本摘要，由 SDK 用同一回合中的调用补齐身份。
	if (!label.success) {
		const legacy = version.strict().safeParse(raw);
		if (!legacy.success) return;
		return { tool_output: legacy.data };
	}
	const receipt = LocalFileMutationSchema.safeParse(raw);
	const summary = receipt.success ? receipt : version.safeParse(raw);
	return { tool_name: label.data.tool_name, ...(summary.success ? { tool_output: summary.data } : {}) };
}

function projectMutationItem(item: AgentsItem): SessionEvent | undefined {
	const base = {
		event_id: item.id,
		type: item.type,
		metadata: { turn_id: item.turn_id, ...(item.call_id ? { call_id: item.call_id } : {}) },
	};
	if (item.type === "function_call") {
		const name = mutationName.safeParse(item.name);
		if (!name.success) return;
		const input = z.object({ path: z.string().min(1).max(4096) }).safeParse(item.arguments);
		return {
			...base,
			metadata: { ...base.metadata, tool_name: name.data, ...(input.success ? { tool_input: input.data } : {}) },
		};
	}
	if (!item.call_id) return;
	if (typeof item.error === "string") {
		const error = /^\[([a-z_]+)\] ((?:kit_)?local_(?:edit|write)): ([^\r\n]{1,512})$/.exec(item.error);
		if (!error) return;
		return {
			...base,
			is_error: true,
			metadata: { ...base.metadata, tool_name: error[2], tool_output: `[${error[1]}] ${error[3]}` },
		};
	}
	const receipt = mutationReceipt(item.output);
	if (receipt) return { ...base, metadata: { ...base.metadata, ...receipt } };
}

function messageStatus(item: AgentsItem) {
	if (item.status === "failed") return "failed";
	if (item.status === "incomplete") return "interrupted";
	return item.role === "user" || item.status === "completed" ? "completed" : "in_progress";
}

export function toAgentsItemEvent(item: AgentsItem): SessionEvent | undefined {
	if (item.type === "function_call" || item.type === "function_call_output") return projectMutationItem(item);
	if (item.type !== "message" && item.type !== "reasoning") return;
	if (item.type === "message" && !item.role) throw upstreamProtocolError();
	const parts = item.type === "reasoning" ? item.summary : item.content;
	const content = (parts ?? []).flatMap((part) =>
		part.text !== undefined && ["input_text", "output_text", "summary_text"].includes(part.type)
			? [{ type: "text", text: part.text }]
			: [],
	);

	return {
		event_id: item.id,
		type: item.type,
		role: item.role ?? "assistant",
		content,
		metadata: { event_status: messageStatus(item), turn_id: item.turn_id },
	};
}

const liveFrame = z.object({
	type: z.string(),
	event_id: agentsId,
	session_id: agentsId.optional(),
	session: z.object({ id: agentsId }).optional(),
	turn_id: agentsId.nullable().optional(),
	subagent_id: agentsId.nullable().optional(),
	item_id: agentsId.optional(),
	content_index: z.number().int().min(0).max(1023).optional(),
	summary_index: z.number().int().min(0).max(1023).optional(),
	part: textPart.optional(),
	delta: z.string().optional(),
	text: z.string().optional(),
	item: z.unknown().optional(),
	turn: z.unknown().optional(),
});
type LiveFrame = z.infer<typeof liveFrame>;

function parseLiveFrame(raw: unknown, sessionId: string): LiveFrame {
	const parsed = liveFrame.safeParse(raw);
	if (!parsed.success) throw upstreamProtocolError();
	const frame = parsed.data;
	// Session 级事件以嵌套 Session 标识归属，Turn/Item 级事件以外层标识归属。
	const frameSession = frame.session_id ?? frame.session?.id;
	if (frameSession !== sessionId || (frame.session && frame.session.id !== sessionId)) throw upstreamProtocolError();
	return frame;
}

const turnFrames = new Set([
	"agent.session.turn.created",
	"agent.session.turn.in_progress",
	"agent.session.turn.completed",
	"agent.session.turn.failed",
	"agent.session.turn.cancelled",
]);
const itemFrames = new Set(["agent.session.turn.item.added", "agent.session.turn.item.done"]);
const partFrames = new Set([
	"agent.session.turn.content_part.added",
	"agent.session.turn.content_part.done",
	"agent.session.turn.output_text.delta",
	"agent.session.turn.output_text.done",
	"agent.session.turn.reasoning_summary_part.added",
	"agent.session.turn.reasoning_summary_part.done",
	"agent.session.turn.reasoning_summary_text.delta",
	"agent.session.turn.reasoning_summary_text.done",
]);

export function parseAgentsTurn(raw: unknown, sessionId: string): AgentsTurn {
	const parsed = agentsTurn.safeParse(raw);
	if (!parsed.success || parsed.data.subagent_id || (parsed.data.session_id && parsed.data.session_id !== sessionId))
		throw upstreamProtocolError();
	return parsed.data;
}

export function parseAgentsItem(raw: unknown, turnId: string): AgentsItem {
	const parsed = agentsItem.safeParse(raw);
	if (!parsed.success || parsed.data.turn_id !== turnId) throw upstreamProtocolError();
	return parsed.data;
}

function updatePart(item: AgentsItem, frame: LiveFrame) {
	const summary = item.type === "reasoning";
	const index = summary ? frame.summary_index : frame.content_index;
	if (index === undefined) throw upstreamProtocolError();
	const parts = (summary ? item.summary : item.content) ?? [];
	const partType = summary ? "summary_text" : "output_text";
	while (parts.length <= index) parts.push({ type: partType });
	if (frame.part) parts[index] = frame.part;
	else if (frame.delta !== undefined) parts[index] = { type: partType, text: (parts[index]?.text ?? "") + frame.delta };
	else if (frame.text !== undefined) parts[index] = { type: partType, text: frame.text };
	else throw upstreamProtocolError();
	if (summary) item.summary = parts;
	else item.content = parts;
}

/** 增量依赖同一连接见到的完整起点。重连后只有完整 Item 快照才能重建缺失基线。 */
export function createAgentsEventProjection(sessionId: string) {
	const items = new Map<string, AgentsItem>();
	const seen = new Set<string>();
	const finishedItems = new Set<string>();
	const finishedTurns = new Set<string>();
	function remember(set: Set<string>, id: string, limit: number) {
		set.add(id);
		if (set.size > limit) set.delete(set.values().next().value as string);
	}
	function projectTurn(frame: LiveFrame) {
		const turn = parseAgentsTurn(frame.turn, sessionId);
		if (frame.turn_id && frame.turn_id !== turn.id) throw upstreamProtocolError();
		if (finishedTurns.has(turn.id)) return;
		if (agentsTurnEnded(turn)) remember(finishedTurns, turn.id, 256);
		return toAgentsTurnEvent(turn);
	}
	function finishItem(item: AgentsItem) {
		if (!item.status || item.status === "in_progress") item.status = "completed";
		items.delete(item.id);
		remember(finishedItems, item.id, 1024);
		return toAgentsItemEvent(item);
	}
	function projectItem(frame: LiveFrame) {
		if (!frame.turn_id) throw upstreamProtocolError();
		const item = parseAgentsItem(frame.item, frame.turn_id);
		if (finishedItems.has(item.id)) return;
		if (frame.type.endsWith(".done") || item.role === "user") return finishItem(item);
		if (items.has(item.id)) return;
		const event = toAgentsItemEvent(item);
		if (!event) return;
		if (items.size >= 256) throw upstreamProtocolError();
		items.set(item.id, item);
		return event;
	}
	function projectPart(frame: LiveFrame) {
		if (!frame.item_id) return;
		const item = items.get(frame.item_id);
		if (!item || item.turn_id !== frame.turn_id) return;
		updatePart(item, frame);
		return toAgentsItemEvent(item);
	}
	return (raw: unknown): SessionEvent | undefined => {
		const frame = parseLiveFrame(raw, sessionId);
		if (frame.subagent_id || seen.has(frame.event_id)) return;
		remember(seen, frame.event_id, 4096);
		if (turnFrames.has(frame.type)) return projectTurn(frame);
		if (frame.type === "agent.session.requires_action" && frame.turn_id) {
			return toAgentsTurnEvent({ id: frame.turn_id, status: "waiting" });
		}
		if (itemFrames.has(frame.type)) return projectItem(frame);
		if (partFrames.has(frame.type)) return projectPart(frame);
	};
}
