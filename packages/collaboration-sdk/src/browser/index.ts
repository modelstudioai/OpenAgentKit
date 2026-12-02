import { CollaborationClient, type ToolRegistration } from "../client.js";
import type {
	ClientOptions,
	JsonObject,
	LocalToolsRegistration,
	ToolDefinition,
	ToolRegistrationOptions,
} from "../types.js";
import { browserDefinitions } from "./local-tools.js";
import type { BrowserLocalToolOptions } from "./options.js";

export type { ToolRegistration } from "../client.js";
export * from "../types.js";
export { createIndexedDBInvocationStore } from "./journal.js";
export type { BrowserLocalToolOptions } from "./options.js";

interface WebMcpContext {
	registerTool(
		tool: Omit<ToolDefinition, "execute"> & {
			execute(input: JsonObject, context?: { signal?: AbortSignal }): unknown | Promise<unknown>;
		},
		options: { signal: AbortSignal },
	): void | Promise<void>;
}

export interface BrowserToolRegistration extends ToolRegistration {
	webMcp: "disabled" | "unavailable" | "registered" | "failed";
}

export class BrowserCollaborationClient extends CollaborationClient {
	async registerLocalTools(options: BrowserLocalToolOptions): Promise<LocalToolsRegistration> {
		const signal = this.localRegistrationSignal;
		const definitions = await browserDefinitions(options);
		return this.bindLocalTools(options.sessionId, options.directoryHandle.name || ".", definitions, signal);
	}

	override async registerTool(
		tool: ToolDefinition,
		options: ToolRegistrationOptions & { webMcp?: boolean } = {},
	): Promise<BrowserToolRegistration> {
		const registration = await super.registerTool(tool, options);
		const modelContext = (globalThis.document as (Document & { modelContext?: WebMcpContext }) | undefined)
			?.modelContext;
		if (!options.webMcp || typeof modelContext?.registerTool !== "function") {
			return { ...registration, webMcp: options.webMcp ? "unavailable" : "disabled" };
		}

		const controller = new AbortController();
		const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
		let webMcp: BrowserToolRegistration["webMcp"] = "registered";
		try {
			await modelContext.registerTool(
				{
					name: tool.name,
					description: tool.description,
					inputSchema: tool.inputSchema,
					annotations: tool.annotations,
					execute: (input, context) => tool.execute(input, { signal: context?.signal ?? signal }),
				},
				{ signal },
			);
		} catch {
			webMcp = "failed";
		}
		return {
			webMcp,
			async dispose() {
				controller.abort();
				await registration.dispose();
			},
		};
	}
}

export function createBrowserClient(options: ClientOptions) {
	return new BrowserCollaborationClient(options);
}
