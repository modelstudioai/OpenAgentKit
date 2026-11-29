import type { Connection } from "./connection.js";
import type { createCenterRequest } from "./http.js";
import {
	asError,
	CollaborationError,
	isObject,
	type JsonObject,
	type SessionDetails,
	type SessionView,
} from "./types.js";

type Listener = (view: SessionView) => void;
interface Watch {
	listeners: Set<Listener>;
	view?: SessionView;
	live: JsonObject[];
	historyIds: Set<string>;
	dirty: boolean;
	refreshing?: Promise<void>;
	link?: Connection;
	abort?: AbortController;
}

function eventId(event: JsonObject) {
	const id = event.event_id ?? (isObject(event.event) ? event.event.id : event.id);
	return typeof id === "string" ? id : undefined;
}

export class Sessions {
	private readonly watches = new Map<string, Watch>();

	constructor(
		private readonly request: ReturnType<typeof createCenterRequest>,
		private readonly token: () => string,
		private readonly report: (error: Error) => void,
	) {}

	watch(id: string, listener: Listener, connection?: Connection): () => void {
		let watch = this.watches.get(id);
		if (!watch) {
			watch = { listeners: new Set(), live: [], historyIds: new Set(), dirty: false };
			this.watches.set(id, watch);
		}
		const current = watch;
		current.listeners.add(listener);
		if (current.view) this.emit(listener, current.view);
		if (connection) void this.attach(connection, id, current).catch((error) => this.report(asError(error)));
		return () => {
			if (!current.listeners.delete(listener) || current.listeners.size > 0) return;
			this.watches.delete(id);
			current.abort?.abort();
			if (current.link?.authorized) {
				void current.link
					.request(
						{ type: "session.unsubscribe", sessionId: id },
						(frame) => frame.type === "session.unsubscribed" && frame.sessionId === id,
					)
					.catch((error) => this.report(asError(error)));
			}
		};
	}

	async restore(connection: Connection) {
		for (const [id, watch] of this.watches) {
			try {
				await this.attach(connection, id, watch);
			} catch (error) {
				if (!connection.authorized) throw error;
				this.report(asError(error));
			}
		}
	}

	detach(connection: Connection) {
		for (const watch of this.watches.values()) {
			if (watch.link !== connection) continue;
			watch.abort?.abort();
			watch.link = undefined;
			watch.refreshing = undefined;
		}
	}

	async items(id: string, page?: string, signal?: AbortSignal) {
		const query = new URLSearchParams({ limit: "50" });
		if (page) query.set("page", page);
		return this.request<{ data: JsonObject[]; next_page?: string | null }>(
			`/v1/sessions/${encodeURIComponent(id)}/items?${query}`,
			{ token: this.token(), signal },
		);
	}

	push(frame: JsonObject, connection: Connection) {
		if (typeof frame.sessionId !== "string") return;
		const id = frame.sessionId;
		const watch = this.watches.get(id);
		if (!watch || watch.link !== connection || watch.abort?.signal.aborted) return;
		if (frame.type === "session.changed") {
			if (frame.reset) watch.live = [];
			this.refresh(id, watch);
		} else if (frame.type === "session.delta" && isObject(frame.event)) {
			const key = eventId(frame.event);
			if (key && watch.historyIds.has(key)) return;
			watch.live.push(frame.event);
			if (watch.view) this.publish(watch, watch.view.session, watch.view.items);
		}
	}

	private async attach(connection: Connection, id: string, watch: Watch) {
		if (watch.link === connection || this.watches.get(id) !== watch) return;
		watch.abort?.abort();
		const controller = new AbortController();
		watch.link = connection;
		watch.abort = controller;
		watch.live = [];
		watch.historyIds.clear();
		try {
			await connection.request(
				{ type: "session.subscribe", sessionId: id },
				(frame) => frame.type === "session.changed" && frame.sessionId === id,
			);
			if (!controller.signal.aborted) this.refresh(id, watch);
		} catch (error) {
			if (watch.abort === controller) {
				watch.link = undefined;
				controller.abort();
			}
			throw error;
		}
	}

	private async loadHistory(id: string, signal: AbortSignal) {
		const all: JsonObject[] = [];
		const offsets = new Set<string>();
		let next: string | undefined;
		do {
			const page = await this.items(id, next, signal);
			all.push(...page.data);
			next = page.next_page ?? undefined;
			if (next) {
				if (offsets.has(next)) throw new CollaborationError("history_cursor_repeated");
				offsets.add(next);
			}
		} while (next);
		return all;
	}

	private refresh(id: string, watch: Watch) {
		const signal = watch.abort?.signal;
		if (!signal || signal.aborted) return;
		watch.dirty = true;
		if (watch.refreshing) return;
		const task = (async () => {
			while (watch.dirty && !signal.aborted) {
				watch.dirty = false;
				const [session, entries] = await Promise.all([
					this.request<SessionDetails>(`/v1/sessions/${encodeURIComponent(id)}`, { token: this.token(), signal }),
					this.loadHistory(id, signal),
				]);
				if (signal.aborted) return;
				const deduplicated = new Map<string | symbol, JsonObject>();
				for (const item of entries) deduplicated.set(eventId(item) ?? Symbol(), item);
				const items = [...deduplicated.values()];
				watch.historyIds = new Set(
					items.flatMap((item) => {
						const key = eventId(item);
						return key && item.status !== "in_progress" ? [key] : [];
					}),
				);
				watch.live = watch.live.filter((item) => {
					const key = eventId(item);
					return !key || !watch.historyIds.has(key);
				});
				this.publish(watch, session, items);
			}
		})();
		watch.refreshing = task;
		void task
			.catch((error) => {
				if (!signal.aborted) this.report(asError(error));
			})
			.finally(() => {
				if (watch.refreshing !== task) return;
				watch.refreshing = undefined;
				if (watch.dirty && !signal.aborted) this.refresh(id, watch);
			});
	}

	private publish(watch: Watch, session: SessionDetails, items: readonly JsonObject[]) {
		const view = { session, items, liveEvents: [...watch.live] };
		watch.view = view;
		for (const listener of watch.listeners) this.emit(listener, view);
	}

	private emit(listener: Listener, view: SessionView) {
		try {
			listener(view);
		} catch (error) {
			this.report(asError(error));
		}
	}
}
