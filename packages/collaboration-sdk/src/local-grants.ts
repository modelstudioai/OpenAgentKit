import { LocalToolFailure } from "./local-result.js";
import { CollaborationError, type JsonObject, type LocalToolDefinition, type ToolInvocation } from "./types.js";

interface Grant {
	sessionId: string;
	grantId: string;
	workspace: string;
	tools: Map<string, LocalToolDefinition>;
	abort: AbortController;
	dispose?: () => Promise<void>;
	closing?: Promise<void>;
}

const knownNames = new Set(["local_read", "local_glob", "local_grep", "local_write", "local_edit", "local_bash"]);

export function needsApproval(name: string, args: JsonObject) {
	if (name === "local_write" || name === "local_edit") return true;
	return name === "local_bash" && args.action !== "list" && args.action !== "logs";
}

export class LocalGrants {
	private readonly grants = new Map<string, Grant>();
	private readonly pendingCleanups = new Set<Promise<void>>();

	bind(sessionId: string, workspace: string, definitions: LocalToolDefinition[], dispose?: () => Promise<void>) {
		if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId))
			throw new CollaborationError("invalid_session_id");
		if (!workspace.trim() || workspace.length > 4096 || !definitions.length)
			throw new CollaborationError("invalid_workspace");
		const tools = new Map(definitions.map((definition) => [definition.name, definition]));
		if (tools.size !== definitions.length || definitions.some((d) => !knownNames.has(d.name))) {
			throw new CollaborationError("invalid_tool_definition");
		}
		const grant: Grant = {
			sessionId,
			grantId: crypto.randomUUID(),
			workspace,
			tools,
			abort: new AbortController(),
			dispose,
		};
		const previous = this.grants.get(sessionId);
		this.grants.set(sessionId, grant);
		return { grant, previous };
	}

	remove(grant: Grant) {
		if (this.grants.get(grant.sessionId) === grant) this.grants.delete(grant.sessionId);
		return this.close(grant);
	}

	private close(grant: Grant) {
		if (grant.closing) return grant.closing;
		const cleanup = Promise.resolve().then(() => grant.dispose?.());
		grant.closing = cleanup;
		this.pendingCleanups.add(cleanup);
		const forget = () => this.pendingCleanups.delete(cleanup);
		void cleanup.then(forget, forget);
		grant.abort.abort();
		return cleanup;
	}

	async clear() {
		const grants = [...this.grants.values()];
		this.grants.clear();
		for (const grant of grants) this.close(grant);
		const results = await Promise.allSettled(this.pendingCleanups);
		const failures = results.filter((result) => result.status === "rejected");
		if (failures.length)
			throw new AggregateError(
				failures.map((failure) => failure.reason),
				"local_tools_cleanup_failed",
			);
	}

	get active() {
		return this.grants.size > 0;
	}

	hasTool(name: string) {
		return [...this.grants.values()].some((grant) => grant.tools.has(name));
	}

	snapshot() {
		const tools = new Map<
			string,
			{
				name: string;
				description: string;
				parameters: LocalToolDefinition["inputSchema"];
				approval: boolean;
				connectionBound: true;
				localScopes: { sessionId: string; grantId: string; workspace: string }[];
			}
		>();
		for (const { tools: definitions, sessionId, grantId, workspace } of this.grants.values()) {
			for (const { name, description, inputSchema } of definitions.values()) {
				let entry = tools.get(name);
				if (!entry) {
					entry = {
						name,
						description,
						parameters: inputSchema,
						approval: needsApproval(name, {}),
						connectionBound: true,
						localScopes: [],
					};
					tools.set(name, entry);
				}
				entry.localScopes.push({ sessionId, grantId, workspace });
			}
		}
		return [...tools.values()];
	}

	private resolve(name: string, sessionId: string, grantId: string | undefined) {
		const grant = this.grants.get(sessionId);
		const tool = grant?.tools.get(name);
		if (!grant || !tool || grantId !== grant.grantId || grant.abort.signal.aborted)
			throw new LocalToolFailure("permission_denied");
		return { grant, tool };
	}

	preview(sessionId: string, grantId: string, args: JsonObject) {
		const { tool } = this.resolve("local_bash", sessionId, grantId);
		return args.action === "stop" ? tool.preview?.(args) : undefined;
	}

	async execute(invocation: ToolInvocation, signal: AbortSignal) {
		signal.throwIfAborted();
		const { grant, tool } = this.resolve(invocation.name, invocation.sessionId, invocation.grantId);
		const deadline = Date.parse(invocation.expiresAt ?? "");
		if (
			!Number.isFinite(deadline) ||
			deadline <= Date.now() ||
			(needsApproval(invocation.name, invocation.arguments) && invocation.approved !== true)
		) {
			throw new LocalToolFailure("permission_denied");
		}
		// The host owns an accepted background start, including the wait for its port.
		const background =
			invocation.name === "local_bash" &&
			(invocation.arguments.action === "start" || invocation.arguments.run_in_background === true);
		const combined = AbortSignal.any([
			grant.abort.signal,
			...(background ? [] : [signal]),
			AbortSignal.timeout(Math.min(2_147_483_647, Math.max(1, deadline - Date.now()))),
		]);
		combined.throwIfAborted();
		return tool.execute(invocation.arguments, { signal: combined, invocation });
	}
}
