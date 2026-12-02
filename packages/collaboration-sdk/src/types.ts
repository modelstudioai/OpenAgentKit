export type JsonObject = Record<string, unknown>;
export type Scope = "chat" | "tools";

export interface Device {
	deviceId: string;
	groupId: string;
	scopes: Scope[];
}

export interface DeviceCredential extends Device {
	token: string;
}

export interface CredentialStore {
	load(): DeviceCredential | undefined | Promise<DeviceCredential | undefined>;
	save(credential: DeviceCredential): void | Promise<void>;
}

export interface ToolInvocation {
	invocationId: string;
	name: string;
	sessionId: string;
	turnId: string;
	callId: string;
	arguments: JsonObject;
	replay: boolean;
	/** Only supplied by a center supporting session-scoped local tools. */
	grantId?: string;
	approved?: boolean;
	expiresAt?: string;
}

export interface ToolDefinition {
	name: string;
	description: string;
	inputSchema: JsonObject & { type: "object" };
	annotations?: { readOnlyHint?: boolean; consequentialHint?: boolean; untrustedContentHint?: boolean };
	execute(input: JsonObject, context: { signal: AbortSignal; invocation?: ToolInvocation }): unknown | Promise<unknown>;
}

export interface LocalToolsRegistration {
	readonly names: readonly string[];
	dispose(): Promise<void>;
}

export interface LocalToolDefinition extends ToolDefinition {
	/** Looks up an existing background job for the approval card without running a command. */
	preview?(input: JsonObject): { command: string; cwd: string } | undefined;
}

export interface ToolRegistrationOptions {
	approval?: boolean;
	signal?: AbortSignal;
}

export interface InvocationResult {
	success: boolean;
	output?: string;
	error?: string;
}

export interface InvocationStore {
	read(id: string): Promise<"started" | InvocationResult | undefined>;
	claim(id: string): Promise<boolean>;
	complete(id: string, result: InvocationResult): Promise<void>;
}

export type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting";

export interface ClientOptions {
	baseUrl: string;
	credentialStore?: CredentialStore;
	invocationStore?: InvocationStore;
	fetchImpl?: typeof fetch;
	createSocket?: (url: string) => WebSocket;
	reconnect?: boolean;
	onConnectionState?: (state: ConnectionState) => void;
	onError?: (error: Error) => void;
}

export interface SessionSummary {
	id: string;
	remoteId: string | null;
	version: number;
	creating?: boolean;
}

export interface SessionDetails extends SessionSummary {
	status: string;
}

export interface SessionView {
	session: SessionDetails;
	items: readonly JsonObject[];
	liveEvents: readonly JsonObject[];
}

export type CommandStatus = "pending" | "sending" | "accepted" | "rejected";

export class CollaborationError extends Error {
	constructor(
		readonly code: string,
		readonly status?: number,
	) {
		super(code);
		this.name = "CollaborationError";
	}
}

export function isObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asError(error: unknown): Error {
	return error instanceof Error ? error : new CollaborationError("request_failed");
}
