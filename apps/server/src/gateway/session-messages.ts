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

/**
 * 列出接口的每一项都入库，包括 session_status、reasoning、error。
 * 没有 id 的项无法按事件定位，仍然跳过。
 */
export function listedMessageFromProvider(event: ProviderSessionEvent): ListedSessionMessage | null {
	const raw = event.raw ?? {};
	const id = text(raw.id) ?? event.id;
	if (!id) return null;
	const type = text(raw.type) ?? (event.raw_type || event.type);
	const role = text(raw.role) ?? event.role;
	return {
		id,
		object: text(raw.object) ?? "event",
		status: text(raw.status) ?? "completed",
		role: role ?? (type === "message" ? "assistant" : ""),
		type,
		created_at: text(raw.created_at) ?? new Date(0).toISOString(),
		content: listedContent(event, raw),
		metadata: listedMetadata(raw),
		is_error: typeof raw.is_error === "boolean" ? raw.is_error : null,
	};
}
