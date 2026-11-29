import type { Connection } from "./connection.js";
import {
	CollaborationError,
	type InvocationResult,
	type InvocationStore,
	isObject,
	type JsonObject,
	type ToolDefinition,
	type ToolInvocation,
} from "./types.js";

type Registration = { definition: ToolDefinition; approval: boolean };
const encoder = new TextEncoder();

export class MemoryInvocationStore implements InvocationStore {
	private readonly records = new Map<string, "started" | InvocationResult>();

	async read(id: string) {
		return this.records.get(id);
	}
	async claim(id: string) {
		if (this.records.has(id)) return false;
		this.records.set(id, "started");
		return true;
	}
	async complete(id: string, result: InvocationResult) {
		this.records.set(id, result);
	}
}

export class Tools {
	private readonly definitions = new Map<string, Registration>();

	constructor(private readonly journal: InvocationStore) {}

	add(definition: ToolDefinition, approval: boolean) {
		if (
			!/^[a-zA-Z0-9_.:-]{1,64}$/.test(definition.name) ||
			!definition.description.trim() ||
			definition.description.trim().length > 256 ||
			definition.inputSchema.type !== "object"
		) {
			throw new CollaborationError("invalid_tool_definition");
		}
		const name = definition.name;
		if (this.definitions.has(name)) throw new CollaborationError("tool_already_registered");
		const registration = {
			definition: { ...definition, inputSchema: structuredClone(definition.inputSchema) },
			approval,
		};
		this.definitions.set(name, registration);
		const remove = () => {
			if (this.definitions.get(name) === registration) this.definitions.delete(name);
		};
		try {
			this.snapshot();
		} catch (error) {
			remove();
			throw error;
		}
		return remove;
	}

	publish(connection: Connection) {
		return connection.request(
			{ type: "tools.replace", tools: this.snapshot() },
			(frame) => frame.type === "tools.registered",
		);
	}

	async invoke(frame: JsonObject, connection: Connection, signal: AbortSignal) {
		const { invocationId, name, sessionId, turnId, callId, arguments: args, replay } = frame;
		if (
			typeof invocationId !== "string" ||
			typeof name !== "string" ||
			typeof sessionId !== "string" ||
			typeof turnId !== "string" ||
			typeof callId !== "string" ||
			!isObject(args) ||
			typeof replay !== "boolean"
		) {
			throw new CollaborationError("invalid_invocation");
		}
		const invocation = { invocationId, name, sessionId, turnId, callId, arguments: args, replay };
		let result = await this.journal.read(invocationId);
		if (!result && !replay) {
			signal.throwIfAborted();
			if (!(await this.journal.claim(invocationId))) return;
			result = await this.execute(invocation, signal);
			await this.journal.complete(invocationId, result);
		}
		if (!result || result === "started") throw new CollaborationError("invocation_result_unknown");
		if (signal.aborted) return;
		await connection.request(
			{ type: "tool.result", invocationId, ...result },
			(reply) => reply.type === "tool.ack" && reply.invocationId === invocationId,
		);
	}

	private snapshot() {
		const tools = [...this.definitions.values()].map(({ approval, definition }) => ({
			name: definition.name,
			description: definition.description.trim(),
			parameters: definition.inputSchema,
			approval,
		}));
		if (tools.length > 25 || encoder.encode(JSON.stringify(tools)).length > 22_000) {
			throw new CollaborationError("tool_list_too_large");
		}
		return tools;
	}

	private async execute(invocation: ToolInvocation, signal: AbortSignal): Promise<InvocationResult> {
		const tool = this.definitions.get(invocation.name)?.definition;
		if (!tool) return { success: false, error: "tool_unavailable" };
		try {
			signal.throwIfAborted();
			const value = await tool.execute(invocation.arguments, { signal, invocation });
			const output = typeof value === "string" ? value : JSON.stringify(value ?? null);
			if (output === undefined) return { success: false, error: "tool_result_not_serializable" };
			const result = { success: true, output };
			const frame = { type: "tool.result", invocationId: invocation.invocationId, ...result };
			if (output.length > 30_000 || encoder.encode(JSON.stringify(frame)).length > 65_536) {
				return { success: false, error: "tool_result_too_large" };
			}
			return result;
		} catch {
			signal.throwIfAborted();
			return { success: false, error: "tool_execution_failed" };
		}
	}
}
