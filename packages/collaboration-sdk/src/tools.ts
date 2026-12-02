import type { Connection } from "./connection.js";
import { LocalGrants } from "./local-grants.js";
import { fitsOutput, LocalToolFailure, localReceipt } from "./local-result.js";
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
	readonly local = new LocalGrants();
	private readonly executing = new Map<string, Promise<InvocationResult | undefined>>();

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
		if (this.definitions.has(name) || this.local.hasTool(name)) throw new CollaborationError("tool_already_registered");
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
		if (this.local.active && !connection.supportsLocalTools) throw new CollaborationError("local_tools_unsupported");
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
		const invocation: ToolInvocation = { invocationId, name, sessionId, turnId, callId, arguments: args, replay };
		if (typeof frame.grantId === "string") {
			invocation.grantId = frame.grantId;
			invocation.approved = frame.approved === true;
			if (typeof frame.expiresAt === "string") invocation.expiresAt = frame.expiresAt;
		}
		const result = await this.receipt(invocation, signal);
		if (!result || signal.aborted) return;
		await connection.request(
			{ type: "tool.result", invocationId, ...result },
			(reply) => reply.type === "tool.ack" && reply.invocationId === invocationId,
		);
	}

	private async receipt(invocation: ToolInvocation, signal: AbortSignal) {
		const { invocationId, replay } = invocation;
		const active = this.executing.get(invocationId);
		// A reconnect may request a receipt while the original command is still starting.
		if (active) return replay ? active : undefined;
		const operation = this.recoverOrExecute(invocation, signal);
		if (replay) return operation;
		this.executing.set(invocationId, operation);
		try {
			return await operation;
		} finally {
			this.executing.delete(invocationId);
		}
	}

	private async recoverOrExecute(invocation: ToolInvocation, signal: AbortSignal) {
		const { invocationId, replay } = invocation;
		const saved = await this.journal.read(invocationId);
		if (saved === "started" || (!saved && replay)) throw new CollaborationError("invocation_result_unknown");
		if (saved) return saved;
		signal.throwIfAborted();
		if (!(await this.journal.claim(invocationId))) return;
		const result = await this.execute(invocation, signal);
		await this.journal.complete(invocationId, result);
		return result;
	}

	async preview(frame: JsonObject, connection: Connection) {
		const { invocationId, sessionId, grantId, arguments: args } = frame;
		if (
			typeof invocationId !== "string" ||
			typeof sessionId !== "string" ||
			typeof grantId !== "string" ||
			frame.name !== "local_bash" ||
			!isObject(args)
		)
			throw new CollaborationError("invalid_invocation");
		let preview: { command: string; cwd: string } | undefined;
		try {
			if (Date.parse(String(frame.expiresAt)) > Date.now()) preview = this.local.preview(sessionId, grantId, args);
		} catch {
			/* A revoked grant cannot supply an approval preview. */
		}
		await connection.request(
			{ type: "tool.preview.result", invocationId, ...(preview ? { preview } : { error: "preview_unavailable" }) },
			(reply) => reply.type === "tool.preview.ack" && reply.invocationId === invocationId,
		);
	}

	snapshot() {
		const tools = [...this.definitions.values()].map(({ approval, definition }) => ({
			name: definition.name,
			description: definition.description.trim(),
			parameters: definition.inputSchema,
			approval,
		}));
		const local = this.local.snapshot();
		if (local.some((t) => this.definitions.has(t.name))) throw new CollaborationError("tool_already_registered");
		const all = [...tools, ...local];
		if (all.length > 25 || encoder.encode(JSON.stringify(all)).length > 22_000) {
			throw new CollaborationError("tool_list_too_large");
		}
		return all;
	}

	private async execute(invocation: ToolInvocation, signal: AbortSignal): Promise<InvocationResult> {
		const tool = this.definitions.get(invocation.name)?.definition;
		try {
			if (invocation.grantId || this.local.hasTool(invocation.name)) {
				return localReceipt(invocation, await this.local.execute(invocation, signal));
			}
			if (!tool) return { success: false, error: "tool_unavailable" };
			signal.throwIfAborted();
			const value = await tool.execute(invocation.arguments, { signal, invocation });
			const output = typeof value === "string" ? value : JSON.stringify(value ?? null);
			if (output === undefined) return { success: false, error: "tool_result_not_serializable" };
			const result = { success: true, output };
			if (!fitsOutput(invocation.invocationId, output)) {
				return { success: false, error: "tool_result_too_large" };
			}
			return result;
		} catch (error) {
			if (error instanceof LocalToolFailure) {
				return {
					success: false,
					error: JSON.stringify({
						code: error.code,
						...(error.reason && { reason: error.reason }),
						message: error.message.slice(0, 250),
					}),
				};
			}
			signal.throwIfAborted();
			return { success: false, error: "tool_execution_failed" };
		}
	}
}
