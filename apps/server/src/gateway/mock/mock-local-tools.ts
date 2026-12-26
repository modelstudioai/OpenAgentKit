import { randomUUID } from "node:crypto";
import {
	ClarificationArgumentsSchema,
	clarificationFunctionName,
	isDirectLocalTool,
	isLocalExtension,
	KitError,
	type LocalToolCall,
	LocalToolDefinitionSchema,
	type SessionEvent,
} from "@openagentkit/sdk/protocol";
import { z } from "zod";
import type { GatewayLocalTools, ProviderGateway } from "../types.ts";

type Selection = Pick<LocalToolCall, "name" | "arguments">;

export interface MockFunctionState {
	status: string;
	stopReason?: string;
	localPreset?: boolean;
	clarification?: boolean;
	writeProtection?: GatewayLocalTools["writeProtection"];
	localSelection?: Selection;
	localCall?: LocalToolCall;
}

type Push<T> = (session: T, event: SessionEvent) => void;

function explicitRequest(text: string): Selection | undefined {
	const explicit = /^\s*(kit_local_[a-zA-Z0-9_-]+)\s*(\{[\s\S]*\})?\s*$/.exec(text);
	if (!explicit?.[1] || ["kit_local_catalog", "kit_local_call"].includes(explicit[1])) return;
	try {
		const args = JSON.parse(explicit[2] ?? "{}");
		if (args && typeof args === "object" && !Array.isArray(args)) return { name: explicit[1], arguments: args };
	} catch {
		return;
	}
}

function request(text: string): Selection | undefined {
	if (text.trimStart().startsWith("kit_local_")) return explicitRequest(text);
	// 预置入口始终存在，但不应让普通云端回合因提到 README 或目录而等待本机连接。
	if (!/本机|本地|local tools?/i.test(text)) return;
	const write = /(写入|新建|创建).*(测试文件|kit-local-demo\.txt|summary\.md)/i.exec(text);
	if (write)
		return {
			name: "kit_local_write",
			arguments: {
				path: write[2] === "summary.md" ? "summary.md" : "kit-local-demo.txt",
				content: "OpenAgentKit local tools demo\n",
			},
		};
	if (/note\.md/i.test(text)) return { name: "kit_local_read", arguments: { path: "note.md" } };
	if (/readme(?:\.md)?/i.test(text)) return { name: "kit_local_read", arguments: { path: "README.md" } };
	if (/列出.*目录|查看.*本[机地]工具/.test(text)) return { name: "kit_local_list", arguments: {} };
}

function enqueue<T extends MockFunctionState>(session: T, selected: Selection, push: Push<T>) {
	const call: LocalToolCall = {
		request_event_id: `evt_${randomUUID()}`,
		call_id: `call_${randomUUID()}`,
		...selected,
	};
	session.localCall = call;
	session.status = "idle";
	session.stopReason = "requires_action";
	push(session, {
		event_id: call.request_event_id,
		type: "function_call",
		role: "assistant",
		content: [
			{ type: "data", data: { call_id: call.call_id, name: call.name, arguments: JSON.stringify(call.arguments) } },
		],
	});
	push(session, {
		event_id: `evt_${randomUUID()}`,
		type: "session_status",
		metadata: {
			status: "idle",
			stop_reason: { type: "requires_action", pending_function_call_ids: [call.call_id] },
		},
	});
	return true;
}

/** Mock 只模拟选用已授权的 Function，不在 server 读写任何本机内容。 */
export function beginMockFunction<T extends MockFunctionState>(session: T, text: string, push: Push<T>) {
	if (session.clarification && text.startsWith(`${clarificationFunctionName} `)) {
		try {
			const argumentsValue = ClarificationArgumentsSchema.parse(
				JSON.parse(text.slice(clarificationFunctionName.length)),
			);
			return enqueue(session, { name: clarificationFunctionName, arguments: argumentsValue }, push);
		} catch {
			return false;
		}
	}
	if (!session.localPreset) return false;
	const selected = request(text);
	if (!selected) return false;
	if (isDirectLocalTool(selected.name)) return enqueue(session, selected, push);
	if (!isLocalExtension(selected.name)) return false;
	session.localSelection = selected;
	return enqueue(session, { name: "kit_local_catalog", arguments: {} }, push);
}

const catalog = z.strictObject({ tools: z.array(LocalToolDefinitionSchema) });

function authorized(output: string, selection: Selection) {
	try {
		const { tools } = catalog.parse(JSON.parse(output));
		return tools.filter((tool) => tool.name === selection.name).length === 1;
	} catch {
		return false;
	}
}

export function mockLocalToolGateway<T extends MockFunctionState>(
	sessions: Map<string, T>,
	push: Push<T>,
	generate: (session: T, text: string, emitArtifact: boolean) => Promise<void>,
): Pick<ProviderGateway, "getLocalTools" | "sendFunctionOutput"> {
	const lookup = (id: string) => {
		const session = sessions.get(id);
		if (!session) throw new KitError("not_found", "会话不存在");
		return session;
	};
	return {
		async getLocalTools(id) {
			const session = lookup(id);
			return {
				status: session.status,
				requiresAction: session.stopReason === "requires_action",
				mode: session.localPreset ? "preset" : "unsupported",
				...(session.clarification ? { clarification: true } : {}),
				...(session.writeProtection ? { writeProtection: session.writeProtection } : {}),
				pendingIds: session.localCall ? [session.localCall.call_id] : [],
			};
		},
		async sendFunctionOutput(id, { call_id, session_thread_id, request_event_id, output, is_error }) {
			const session = lookup(id);
			const call = session.localCall;
			if (
				!call ||
				call.request_event_id !== request_event_id ||
				call.call_id !== call_id ||
				call.session_thread_id !== session_thread_id
			)
				throw new KitError("conflict", "本地调用已过期");
			const eventId = `evt_${randomUUID()}`;
			session.localCall = undefined;
			session.status = "running";
			session.stopReason = undefined;
			push(session, {
				event_id: eventId,
				type: "function_call_output",
				role: "tool",
				is_error,
				content: [{ type: "data", data: { call_id, output } }],
			});
			push(session, { event_id: `evt_${randomUUID()}`, type: "session_status", metadata: { status: "running" } });
			const selected = session.localSelection;
			session.localSelection = undefined;
			if (selected && !is_error && authorized(output, selected)) {
				enqueue(session, { name: "kit_local_call", arguments: selected }, push);
			} else if (selected) {
				void generate(session, "本地工具未完成：请重新连接本机并勾选所需工具。", false);
			} else if (call.name === clarificationFunctionName) {
				void generate(session, `澄清结果：${output.slice(0, 512)}`, false);
			} else {
				void generate(session, `本地工具${is_error ? "未完成" : "已返回"}：${output.slice(0, 512)}`, false);
			}
			return { event_ids: [eventId] };
		},
	};
}
