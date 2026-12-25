import type { SessionSummary } from "../protocol/index.ts";
import type { KitClient } from "../providers/kit/client.ts";
import { createObservable } from "../state.ts";

export interface SessionPageState {
	sessions: SessionSummary[];
	initialized: boolean;
	loading: boolean;
	loadingMore: boolean;
	hasMore: boolean;
	error: string | null;
}
export interface SessionPage extends SessionPageState {
	load(): void;
	reload(): void;
	loadMore(): void;
	retry(): void;
}
export const EMPTY_SESSION_PAGE: SessionPageState = {
	sessions: [],
	initialized: false,
	loading: false,
	loadingMore: false,
	hasMore: false,
	error: null,
};
interface PendingPage {
	controller: AbortController;
	cursor: string | null;
	seen: Set<string>;
	busy: boolean;
	failed: "reset" | "more" | null;
}

interface RangeOptions {
	cursor?: string | null;
	seen?: Set<string>;
	previous?: SessionSummary[];
	targets?: Set<string>;
}

interface StatusPoll {
	before: Map<string, SessionPageState>;
	missing: Set<string>;
}

function affectedSlugs(summaries: SessionSummary[], poll?: StatusPoll) {
	if (!poll) return [""];
	if (poll.missing.size) return poll.before.keys();
	return new Set(["", ...summaries.map((row) => row.agent_slug)]);
}

function checkPage(slug: string, rows: SessionSummary[], cursor: string | null, seen: Set<string>) {
	if (slug && rows.some((row) => row.agent_slug !== slug)) throw new Error("会话与智能体不匹配");
	if (!cursor) return;
	if (seen.has(cursor) || !rows.length) throw new Error("会话游标未推进");
	seen.add(cursor);
}

// 只补回被新会话挤出首屏的行数，不以找到某一条记录为条件无限翻页。
function shiftedRows(previous: SessionSummary[] | undefined, first: SessionSummary[]) {
	if (!previous?.length) return 0;
	const known = new Set(previous.map((row) => row.session_id));
	return first.reduce((count, row) => count + (known.has(row.session_id) ? 0 : 1), 0);
}

function sameSummary(a: SessionSummary, b: SessionSummary) {
	return (
		a.agent_slug === b.agent_slug &&
		a.status === b.status &&
		a.last_event_at === b.last_event_at &&
		a.created_at === b.created_at &&
		a.title === b.title &&
		a.permission === b.permission &&
		a.history_only === b.history_only
	);
}

function replaceSummaries(rows: SessionSummary[], updates: Map<string, SessionSummary>, missing?: Set<string>) {
	let changed: SessionSummary[] | undefined;
	for (const [index, row] of rows.entries()) {
		const fresh = updates.get(row.session_id);
		if (!fresh || sameSummary(row, fresh)) continue;
		changed ??= rows.slice();
		changed[index] = fresh;
	}
	if (missing?.size && rows.some((row) => missing.has(row.session_id)))
		return (changed ?? rows).filter((row) => !missing.has(row.session_id));
	return changed;
}

/** Shared paging cache for groups, recent sessions and search. Cursor advancement is validated before committing a page. */
export function createSessionPages(
	client: KitClient,
	options: { label?: string; query?: string; limit?: number; recentLabel?: string } = {},
) {
	const store = createObservable(new Map<string, SessionPageState>());
	const pending = new Map<string, PendingPage>();
	const pageSize = options.limit ?? 10;
	const update = (slug: string, change: (state: SessionPageState) => SessionPageState) =>
		store.set(new Map(store.getSnapshot()).set(slug, change(store.getSnapshot().get(slug) ?? EMPTY_SESSION_PAGE)));
	// 重新读取已展示的范围，服务端每次最多返回 200 条。局部结果与游标一起交付，
	// 跨页失败或被更新的请求取代时，已展示的列表和下一页位置仍属于同一份快照。
	async function readRange(
		slug: string,
		signal: AbortSignal,
		depth: number,
		{ cursor = null, seen = new Set<string>(), previous, targets }: RangeOptions,
	) {
		const sessions: SessionSummary[] = [];
		let limit = Math.max(depth, pageSize);
		do {
			const result = await client.sessions(
				{
					agentSlug: slug || undefined,
					activeEntryOnly: Boolean(slug),
					q: options.query,
					limit: Math.min(200, limit),
					includeArchived: false,
					pageToken: cursor ?? undefined,
				},
				signal,
			);
			signal.throwIfAborted();
			cursor = result.nextPageToken;
			checkPage(slug, result.sessions, cursor, seen);
			const first = !sessions.length;
			sessions.push(...result.sessions);
			for (const row of result.sessions) targets?.delete(row.session_id);
			if (targets?.size === 0) break;
			// 目标可能因其他已加载会话的活动而后移。首批未找齐时，至少查到原列表末尾。
			if (first) depth = Math.max(depth, previous?.length ?? 0) + shiftedRows(previous, result.sessions);
			limit = depth - sessions.length;
		} while (cursor && limit > 0);
		return { sessions, cursor, seen };
	}
	function request(slug: string, mode: "reset" | "more", retry = false) {
		if (!client.supports("sessions")) return;
		const previous = pending.get(slug);
		if (mode === "more" && (!previous || previous.busy || !previous.cursor || (previous.failed && !retry))) return;
		previous?.controller.abort();
		const current: PendingPage = {
			controller: new AbortController(),
			cursor: previous?.cursor ?? null,
			seen: previous?.seen ?? new Set(),
			busy: true,
			failed: null,
		};
		pending.set(slug, current);
		const isCurrent = () => pending.get(slug) === current && !current.controller.signal.aborted;
		const loaded = mode === "reset" && !options.query ? store.getSnapshot().get(slug)?.sessions : undefined;
		update(slug, (page) => ({ ...page, loading: mode === "reset", loadingMore: mode === "more", error: null }));
		void readRange(
			slug,
			current.controller.signal,
			loaded?.length ?? 0,
			mode === "more" ? { cursor: current.cursor, seen: new Set(current.seen) } : { previous: loaded },
		)
			.then((result) => {
				if (!isCurrent()) return;
				current.cursor = result.cursor;
				current.seen = result.seen;
				current.busy = false;
				update(slug, (page) => {
					const rows = new Map((mode === "more" ? page.sessions : []).map((row) => [row.session_id, row]));
					for (const row of result.sessions) rows.set(row.session_id, row);
					return {
						...EMPTY_SESSION_PAGE,
						sessions: [...rows.values()],
						initialized: true,
						hasMore: result.cursor !== null,
					};
				});
			})
			.catch(() => {
				if (!isCurrent()) return;
				current.failed = mode;
				current.busy = false;
				const label = !slug && options.recentLabel ? options.recentLabel : (options.label ?? "会话");
				update(slug, (page) => ({
					...page,
					loading: false,
					loadingMore: false,
					error: `${mode === "more" ? "更多会话" : label}加载失败，请重试。`,
				}));
			});
	}
	const load = (slug: string) => {
		if (!pending.has(slug)) request(slug, "reset");
	};
	const reload = (slug: string) => request(slug, "reset");
	const loadMore = (slug: string) => request(slug, "more");
	const retry = (slug: string) => request(slug, pending.get(slug)?.failed ?? "reset", true);
	function unchanged(slug: string, before: Map<string, SessionPageState>) {
		const source = before.get(slug);
		return source && source === store.getSnapshot().get(slug) && !source.loading && !source.loadingMore;
	}
	function applySummaries(summaries: SessionSummary[], poll?: StatusPoll) {
		if (!summaries.length && !poll?.missing.size) return;
		const updates = new Map(summaries.map((row) => [row.session_id, row]));
		const snapshot = store.getSnapshot();
		let next: Map<string, SessionPageState> | undefined;
		for (const slug of affectedSlugs(summaries, poll)) {
			const page = snapshot.get(slug);
			if (!page || (poll && !unchanged(slug, poll.before))) continue;
			const sessions = replaceSummaries(page.sessions, updates, poll?.missing);
			if (!sessions) continue;
			next ??= new Map(snapshot);
			next.set(slug, { ...page, sessions });
		}
		if (next) store.set(next);
	}
	function remove(sessionId: string) {
		const snapshot = store.getSnapshot();
		const next = new Map(snapshot);
		for (const [slug, page] of snapshot) {
			if (!page.sessions.some((row) => row.session_id === sessionId)) continue;
			next.set(slug, { ...page, sessions: page.sessions.filter((row) => row.session_id !== sessionId) });
		}
		store.set(next);
	}
	return {
		...store,
		load,
		reload,
		loadMore,
		retry,
		applySummaries,
		unchanged,
		remove,
		readRange,
		page: (slug: string): SessionPage => ({
			...(store.getSnapshot().get(slug) ?? EMPTY_SESSION_PAGE),
			load: () => load(slug),
			reload: () => reload(slug),
			loadMore: () => loadMore(slug),
			retry: () => retry(slug),
		}),
		reloadLoaded: () => {
			for (const slug of pending.keys()) reload(slug);
		},
		keepGroups: (visible: Set<string>) => {
			const next = new Map(store.getSnapshot());
			for (const [slug, page] of pending) {
				if (!slug || visible.has(slug)) continue;
				page.controller.abort();
				pending.delete(slug);
				next.delete(slug);
			}
			if (next.size !== store.getSnapshot().size) store.set(next);
		},
		dispose: () => {
			for (const page of pending.values()) page.controller.abort();
			pending.clear();
		},
	};
}
