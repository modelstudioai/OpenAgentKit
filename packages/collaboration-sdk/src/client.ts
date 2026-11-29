import { Connection } from "./connection.js";
import { centerUrls, createCenterRequest } from "./http.js";
import { Sessions } from "./sessions.js";
import { MemoryInvocationStore, Tools } from "./tools.js";
import {
	asError,
	type ClientOptions,
	CollaborationError,
	type CommandStatus,
	type ConnectionState,
	type DeviceCredential,
	type JsonObject,
	type SessionDetails,
	type SessionSummary,
	type SessionView,
	type ToolDefinition,
	type ToolRegistrationOptions,
} from "./types.js";

interface ActiveConnection {
	link: Connection;
	abort: AbortController;
}

export interface ToolRegistration {
	dispose(): Promise<void>;
}

export class CollaborationClient {
	private readonly urls;
	private readonly request;
	private readonly tools;
	private readonly sessions;
	private active?: ActiveConnection;
	private credential?: DeviceCredential;
	private connecting?: Promise<void>;
	private reconnectTimer?: ReturnType<typeof setTimeout>;
	private retryDelay = 250;
	private generation = 0;
	private running = false;
	private connectedOnce = false;
	private pairing = false;
	private state: ConnectionState = "disconnected";

	constructor(private readonly options: ClientOptions) {
		this.urls = centerUrls(options.baseUrl);
		this.request = createCenterRequest(this.urls.http, options.fetchImpl);
		this.tools = new Tools(options.invocationStore ?? new MemoryInvocationStore());
		this.sessions = new Sessions(
			this.request,
			() => this.token(),
			(error) => this.report(error),
		);
	}

	get connectionState() {
		return this.state;
	}
	get device() {
		if (!this.credential) return undefined;
		const { deviceId, groupId, scopes } = this.credential;
		return { deviceId, groupId, scopes: [...scopes] };
	}

	async pair(code: string, label: string): Promise<DeviceCredential> {
		if (this.running || this.credential || this.pairing) throw new CollaborationError("device_already_selected");
		this.pairing = true;
		try {
			const credential = await this.request<DeviceCredential>("/v1/pair", { body: { code: code.trim(), label } });
			this.credential = { ...credential, scopes: [...credential.scopes] };
			await this.options.credentialStore?.save(credential);
			return credential;
		} finally {
			this.pairing = false;
		}
	}

	connect(credential?: DeviceCredential): Promise<void> {
		if (this.pairing) return Promise.reject(new CollaborationError("pairing_pending"));
		if (credential && this.credential && credential.token !== this.credential.token) {
			return Promise.reject(new CollaborationError("use_new_client_for_other_device"));
		}
		if (this.connecting) return this.connecting;
		if (this.running) {
			return this.state === "connected"
				? Promise.resolve()
				: Promise.reject(new CollaborationError("reconnect_pending"));
		}
		const generation = ++this.generation;
		this.retryDelay = 250;
		this.connectedOnce = false;
		this.running = true;
		this.changeState("connecting");
		const task = (async () => {
			const selected = credential ?? this.credential ?? (await this.options.credentialStore?.load());
			if (!this.isCurrent(generation)) throw new CollaborationError("connection_closed");
			if (!selected) throw new CollaborationError("device_credential_required");
			this.credential = { ...selected, scopes: [...selected.scopes] };
			await this.open(generation);
			this.connectedOnce = true;
		})();
		this.connecting = task;
		void task
			.catch(() => {
				if (this.isCurrent(generation)) this.disconnect();
			})
			.finally(() => {
				if (this.connecting === task) this.connecting = undefined;
			});
		return task;
	}

	disconnect() {
		this.running = false;
		this.generation++;
		this.connecting = undefined;
		clearTimeout(this.reconnectTimer);
		this.reconnectTimer = undefined;
		if (this.active) this.release(this.active);
		this.changeState("disconnected");
	}

	listSessions() {
		return this.request<SessionSummary[]>("/v1/sessions", { token: this.token() });
	}

	createSession() {
		return this.request<SessionSummary>("/v1/sessions", { token: this.token(), method: "POST" });
	}

	getSession(sessionId: string) {
		return this.request<SessionDetails>(this.sessionPath(sessionId), { token: this.token() });
	}

	listItems(sessionId: string, page?: string) {
		return this.sessions.items(sessionId, page);
	}

	watchSession(sessionId: string, listener: (view: SessionView) => void): () => void {
		return this.sessions.watch(sessionId, listener, this.link());
	}

	sendMessage(sessionId: string, commandId: string, text: string) {
		return this.request<{ accepted: true }>(`${this.sessionPath(sessionId)}/messages`, {
			token: this.token(),
			body: { commandId, text },
		});
	}

	cancel(sessionId: string, commandId: string) {
		return this.request<{ accepted: true }>(`${this.sessionPath(sessionId)}/cancel`, {
			token: this.token(),
			body: { commandId },
		});
	}

	getCommand(sessionId: string, commandId: string) {
		return this.request<{ status: CommandStatus }>(
			`${this.sessionPath(sessionId)}/commands/${encodeURIComponent(commandId)}`,
			{ token: this.token() },
		);
	}

	async registerTool(tool: ToolDefinition, options: ToolRegistrationOptions = {}): Promise<ToolRegistration> {
		const { signal, approval = true } = options;
		signal?.throwIfAborted();
		if (this.credential && !this.credential.scopes.includes("tools")) throw new CollaborationError("scope_denied");
		const remove = this.tools.add(tool, approval);
		let disposed = false;
		const dispose = async () => {
			if (disposed) return;
			disposed = true;
			signal?.removeEventListener("abort", onAbort);
			remove();
			const link = this.link();
			if (link) await this.tools.publish(link);
		};
		const onAbort = () => {
			void dispose().catch((error) => this.report(asError(error)));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		try {
			const link = this.link();
			if (link) await this.tools.publish(link);
			signal?.throwIfAborted();
			return { dispose };
		} catch (error) {
			await dispose().catch((failure) => this.report(asError(failure)));
			throw error;
		}
	}

	protected report(error: Error) {
		try {
			this.options.onError?.(error);
		} catch {
			/* Host observers do not own the transport. */
		}
	}

	private async open(generation: number) {
		const socket = (this.options.createSocket ?? ((url: string) => new WebSocket(url)))(this.urls.ws);
		const abort = new AbortController();
		const link = new Connection(
			socket,
			(frame) => this.push(frame, connection),
			(code) => this.closed(connection, code),
		);
		const connection = { link, abort };
		this.active = connection;
		try {
			const frame = await link.request(
				{ type: "authenticate", token: this.token() },
				(reply) => reply.type === "ready",
			);
			const credential = this.credential;
			if (
				!credential ||
				frame.protocol !== "1" ||
				frame.deviceId !== credential.deviceId ||
				frame.groupId !== credential.groupId ||
				!Array.isArray(frame.scopes) ||
				frame.scopes.some((scope) => scope !== "chat" && scope !== "tools")
			) {
				throw new CollaborationError("invalid_ready_frame");
			}
			credential.scopes = [...frame.scopes];
			link.authorized = true;
			if (credential.scopes.includes("tools")) await this.tools.publish(link);
			if (credential.scopes.includes("chat")) await this.sessions.restore(link);
			if (!this.isCurrent(generation) || this.active !== connection) throw new CollaborationError("connection_closed");
			this.retryDelay = 250;
			this.changeState("connected");
		} catch (error) {
			if (this.active === connection) this.release(connection);
			if (error instanceof CollaborationError && error.code === "invalid_ready_frame") this.disconnect();
			throw error;
		}
	}

	private push(frame: JsonObject, connection: ActiveConnection) {
		if (this.active !== connection || !connection.link.authorized) return;
		if (frame.type === "tool.invoke") {
			void this.tools.invoke(frame, connection.link, connection.abort.signal).catch((error) => {
				if (!connection.abort.signal.aborted) this.report(asError(error));
			});
		} else {
			this.sessions.push(frame, connection.link);
		}
	}

	private closed(connection: ActiveConnection, code: number) {
		if (this.active !== connection) return;
		this.release(connection);
		if (code === 1008) {
			this.disconnect();
			this.report(new CollaborationError("device_connection_rejected"));
		} else if (this.connectedOnce) {
			this.scheduleReconnect();
		}
	}

	private scheduleReconnect() {
		if (!this.running || this.reconnectTimer) return;
		if (this.options.reconnect === false) {
			this.disconnect();
			return;
		}
		this.changeState("reconnecting");
		const generation = this.generation;
		const delay = this.retryDelay;
		this.retryDelay = Math.min(10_000, delay * 2);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined;
			if (!this.isCurrent(generation) || this.active) return;
			void this.open(generation).catch((error) => {
				if (!this.isCurrent(generation)) return;
				this.report(asError(error));
				this.scheduleReconnect();
			});
		}, delay);
	}

	private release(connection: ActiveConnection) {
		this.active = undefined;
		connection.abort.abort();
		this.sessions.detach(connection.link);
		connection.link.close();
	}

	private changeState(state: ConnectionState) {
		if (state === this.state) return;
		this.state = state;
		try {
			this.options.onConnectionState?.(state);
		} catch (error) {
			this.report(asError(error));
		}
	}

	private link() {
		return this.active?.link.authorized ? this.active.link : undefined;
	}

	private isCurrent(generation: number) {
		return this.running && this.generation === generation;
	}

	private token() {
		if (!this.credential) throw new CollaborationError("device_credential_required");
		return this.credential.token;
	}

	private sessionPath(id: string) {
		return `/v1/sessions/${encodeURIComponent(id)}`;
	}
}
