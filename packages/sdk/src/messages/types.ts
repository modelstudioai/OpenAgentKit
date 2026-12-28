import type { ArtifactDescriptor, AttachmentRef, SessionEvent } from "../protocol/index.ts";

export type MessagePart = (
	| { type: "text"; text: string }
	| { type: "reasoning"; text: string; status?: "streaming" | "done" | "failed" | "interrupted"; startedAt?: string }
	| {
			type: "tool";
			toolId: string;
			/** 原始调用的展示身份。审批事件与工具回执均不能替换它。 */
			toolRequest?: { kind: "function_call" | "tool_call" | "mcp_call"; threadId: string; eventId?: string };
			/** 云端步骤的审批展示状态。不可用于提交决定，工具终态优先。 */
			approvalStatus?: "pending" | "submitting" | "submitted" | "denied" | "uncertain" | "stale";
			/** 调用目标由原始事件种类决定。缺失证据的自定义调用不猜测执行端。 */
			toolSource?: "local" | "cloud";
			/** 对应本次调用的扩展名称，只用于展示。 */
			extensionLabel?: string;
			/** 区分同一展示时间线上的不同主线程清单。 */
			catalogThread?: string;
			name: string;
			status: "running" | "done" | "error";
			input?: unknown;
			output?: unknown;
			startedAt?: string;
			endedAt?: string;
	  }
	| { type: "artifact"; artifact: ArtifactDescriptor }
	/** 随本条用户消息挂载的附件；乐观气泡与历史重建共用，provider 事件本身不携带。 */
	| { type: "attachment"; file: AttachmentRef }
	| { type: "status"; text: string }
	| { type: "sub-agent"; threadId: string }
	| { type: "unknown"; label: string; value: unknown }
) & { id?: string };

export type MessageStatus = "pending" | "streaming" | "done" | "failed" | "interrupted";
export interface ChatMessage {
	id: string;
	role: "user" | "assistant";
	parts: MessagePart[];
	status: MessageStatus;
	threadId?: string;
	createdAt?: string;
	clientMessageId?: string;
}

/** 一次重建中的单个事件；messages 仅属于当前线程，event 是 ledger 快照的防御性拷贝。 */
export interface MessageTransformInput {
	messages: ChatMessage[];
	event: SessionEvent;
	/** Store 为事件分配的稳定身份；优先使用 Provider event_id，其次传输 cursor。 */
	identity: string;
	/** 主轮起点的稳定身份。null 表示尚未观察到起点，省略时兼容独立消息转换。 */
	turnId?: string | null;
}

export interface MessageTransformResult {
	/** 可以原地修改输入 messages，或返回替代数组。 */
	messages: ChatMessage[];
	artifacts?: ArtifactDescriptor[];
}

/** 同步展示转换；每次重建从空集合开始，转换器不得保留跨重建的累加状态。 */
export type MessageTransformer = (input: MessageTransformInput) => MessageTransformResult;
