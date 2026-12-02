import { CollaborationError, isObject, type JsonObject } from "./types.js";

type Match = (frame: JsonObject) => boolean;
type Pending = { match: Match; resolve(frame: JsonObject): void; reject(error: Error): void };

export class Connection {
	private pending?: Pending;
	private tail: Promise<unknown> = Promise.resolve();
	private readonly opened: Promise<void>;
	private closed = false;
	authorized = false;
	supportsLocalTools = false;

	constructor(
		private readonly socket: WebSocket,
		onPush: (frame: JsonObject) => void,
		onClose: (code: number) => void,
	) {
		this.opened = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new CollaborationError("connection_timeout"));
				this.close();
			}, 8_000);
			socket.addEventListener(
				"open",
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true },
			);
			socket.addEventListener(
				"close",
				(event) => {
					clearTimeout(timer);
					this.closed = true;
					const error = new CollaborationError(
						event.code === 1008 ? "device_connection_rejected" : "connection_closed",
					);
					reject(error);
					this.pending?.reject(error);
					onClose(event.code);
				},
				{ once: true },
			);
			socket.addEventListener(
				"error",
				() => {
					reject(new CollaborationError("connection_failed"));
				},
				{ once: true },
			);
		});

		socket.addEventListener("message", (event) => {
			if (this.closed || typeof event.data !== "string") return;
			const payload = this.parse(event.data);
			if (!payload) return;
			const pending = this.pending;
			if (pending && payload.type === "error") {
				pending.reject(new CollaborationError(typeof payload.code === "string" ? payload.code : "request_failed"));
			} else if (pending?.match(payload)) {
				pending.resolve(payload);
			} else {
				onPush(payload);
			}
		});
	}

	private parse(raw: string): JsonObject | undefined {
		try {
			const frame: unknown = JSON.parse(raw);
			if (isObject(frame)) return frame;
		} catch {
			/* Invalid frames close this connection. */
		}
		this.close();
	}

	request(frame: JsonObject, match: Match): Promise<JsonObject> {
		const next = this.tail.then(async () => {
			await this.opened;
			if (this.closed || this.socket.readyState !== 1) throw new CollaborationError("connection_closed");
			const json = JSON.stringify(frame);
			if (new TextEncoder().encode(json).length > 65_536) throw new CollaborationError("frame_too_large");
			return new Promise<JsonObject>((resolve, reject) => {
				const timer = setTimeout(() => {
					finish();
					reject(new CollaborationError("frame_timeout"));
					this.close();
				}, 10_000);
				const finish = () => {
					this.pending = undefined;
					clearTimeout(timer);
				};
				this.pending = {
					match,
					resolve: (message) => {
						finish();
						resolve(message);
					},
					reject: (error) => {
						finish();
						reject(error);
					},
				};
				try {
					this.socket.send(json);
				} catch {
					finish();
					reject(new CollaborationError("connection_closed"));
					this.close();
				}
			});
		});
		this.tail = next.catch(() => {});
		return next;
	}

	close() {
		this.closed = true;
		this.authorized = false;
		this.pending?.reject(new CollaborationError("connection_closed"));
		if (this.socket.readyState < 2) this.socket.close(1000);
	}
}
