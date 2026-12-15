import { createHash } from "node:crypto";
import { sessionStatusOf } from "@openagentkit/sdk/protocol";
import type { ProviderSessionEvent } from "@openagentpack/sdk";

export type { ProviderSessionEvent };

/** 列出事件接口返回的一条消息。在收成 Kit SessionEvent 之前取出。 */
export interface ListedSessionMessage {
	id: string;
	object: string;
	status: string;
	role: string;
	type: string;
	created_at: string;
	content: unknown;
	metadata: unknown | null;
	is_error: boolean | null;
	/** 列出接口的原始事件。读历史时还原成 SessionEvent，不参与消息筛选。 */
	source?: ProviderSessionEvent;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function listedContent(event: ProviderSessionEvent, raw: Record<string, unknown>) {
	if (Array.isArray(raw.content)) return raw.content;
	return [{ type: "text", text: typeof event.content === "string" ? event.content : "" }];
}

function listedMetadata(raw: Record<string, unknown>) {
	const metadata = raw.metadata;
	if (metadata == null || typeof metadata !== "object") return null;
	return metadata;
}

/** 无 Provider ID 时用内容指纹生成可重复的本地编号，便于覆盖写入且不误判为空会话。 */
function syntheticMessageId(
	event: ProviderSessionEvent,
	type: string,
	role: string,
	createdAt: string,
	content: unknown,
	metadata: unknown,
) {
	const material = JSON.stringify({ type, role, createdAt, content, metadata, rawType: event.raw_type });
	return `kit.noid.${createHash("sha256").update(material).digest("hex").slice(0, 32)}`;
}

/**
 * 列出接口的每一项都入库，包括 session_status、reasoning、error。
 * 没有 Provider ID 时写入稳定的本地编号，避免副本同步丢掉终态。
 */
export function listedMessageFromProvider(event: ProviderSessionEvent): ListedSessionMessage {
	const raw = event.raw ?? {};
	const type = text(raw.type) ?? (event.raw_type || event.type);
	const role = text(raw.role) ?? event.role ?? (type === "message" ? "assistant" : "");
	const created_at = text(raw.created_at) ?? new Date(0).toISOString();
	const content = listedContent(event, raw);
	const metadata = listedMetadata(raw);
	const id = text(raw.id) ?? event.id ?? syntheticMessageId(event, type, role, created_at, content, metadata);
	return {
		id,
		object: text(raw.object) ?? "event",
		status: text(raw.status) ?? "completed",
		role,
		type,
		created_at,
		content,
		metadata,
		is_error: typeof raw.is_error === "boolean" ? raw.is_error : null,
	};
}

const growing = new Set(["in_progress", "running", "pending", "streaming"]);

function sessionStatus(message: ListedSessionMessage) {
	if (message.source?.snapshot) return sessionStatusOf(message.source.snapshot);
	if (message.type !== "session_status" || !Array.isArray(message.content)) return undefined;
	for (const block of message.content) {
		if (!block || typeof block !== "object" || !("data" in block)) continue;
		const data = block.data;
		if (data && typeof data === "object" && "session_status" in data && typeof data.session_status === "string")
			return data.session_status;
	}
	return undefined;
}

/** 同一条事件的正文还会不会变。编号相同只能说明没有新事件，定稿才说明这条可以当成本地副本。 */
export function listedMessageSettled(message: ListedSessionMessage) {
	if (growing.has(message.status)) return false;
	const status = sessionStatus(message);
	return status !== "running" && status !== "rescheduling";
}
