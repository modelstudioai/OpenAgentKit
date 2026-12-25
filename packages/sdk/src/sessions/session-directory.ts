import type { SessionSummary } from "../protocol/index.ts";
import type { KitClient } from "../providers/kit/client.ts";
import { createObservable, createQuery } from "../state.ts";
import { createSessionActions, type SessionAction } from "./session-actions.ts";
import { createSessionPages, EMPTY_SESSION_PAGE, type SessionPageState } from "./session-pages.ts";

const executing = (phase: string) => ["running", "stopping", "requires_action"].includes(phase);

export function createSessionDirectory(
	client: KitClient,
	options: { onExecuted?: (id: string, action: SessionAction) => void } = {},
) {
	const groups = createQuery((signal) => client.sessionAgents(signal));
	// 空 slug 是全局最近，和各分组独立翻页，但同一轮状态变化只发布一份快照。
	const pages = createSessionPages(client, { label: "历史会话", recentLabel: "最近会话" });
	const makeGroup = (slug: string) => ({ slug, ...pages.page(slug) });
	const cache = new Map<string, { source: SessionPageState; group: ReturnType<typeof makeGroup> }>();
	const grouped = (rows: ReturnType<typeof makeGroup>[]) => ({
		groups: rows,
		sessions: rows.flatMap((row) => row.sessions),
	});
	let loaded = grouped([]);
	const applyRecent = (summaries: SessionSummary[]) => pages.applySummaries(summaries);
	let recentSource: SessionPageState | undefined;
	let recent = { ...pages.page(""), applySummaries: applyRecent };
	let statusRefresh: AbortController | undefined;
	let agentCheck: AbortController | undefined;
	let previousChat: { sessionId: string | null; phase: string; failed: boolean } | undefined;
	let reloading = false;
	const store = createObservable(read());
	function read() {
		const groupState = groups.getSnapshot();
		const snapshot = pages.getSnapshot();
		const rows = (groupState.data ?? []).map((slug) => {
			const source = snapshot.get(slug) ?? EMPTY_SESSION_PAGE;
			const cached = cache.get(slug);
			if (cached?.source === source) return cached.group;
			const group = makeGroup(slug);
			cache.set(slug, { source, group });
			return group;
		});
		if (rows.length !== loaded.groups.length || rows.some((row, index) => row !== loaded.groups[index]))
			loaded = grouped(rows);
		if (recentSource !== snapshot.get("")) {
			recentSource = snapshot.get("");
			recent = { ...pages.page(""), applySummaries: applyRecent };
		}
		return {
			groups: loaded.groups,
			sessions: loaded.sessions,
			loading: groupState.loading,
			error: groupState.error ? "历史会话加载失败，请重试。" : null,
			recent,
		};
	}
	const update = () => {
		if (!reloading) store.set(read());
	};
	const subscriptions = new Set<() => void>([groups.subscribe(update), pages.subscribe(update)]);
	const reloadGroups = () => {
		if (!client.supports("sessionAgents")) return;
		void groups.refresh().then((slugs) => {
			if (!slugs || slugs !== groups.getSnapshot().data) return;
			const visible = new Set(slugs);
			for (const slug of cache.keys()) if (!visible.has(slug)) cache.delete(slug);
			pages.keepGroups(visible);
		});
	};
	const reloadDirectory = (removedId?: string) => {
		statusRefresh?.abort();
		statusRefresh = undefined;
		reloading = true;
		try {
			// 成功执行的归档/删除立即失效，后续索引读取失败也不能复活旧行。
			if (removedId) pages.remove(removedId);
			reloadGroups();
			pages.reloadLoaded();
			pages.load("");
		} finally {
			reloading = false;
			update();
		}
	};
	const reload = () => reloadDirectory();
	const actions = createSessionActions(client, (id, action) => {
		reloadDirectory(id);
		options.onExecuted?.(id, action);
	});
	async function refreshStatuses(targets?: Set<string>, executingId?: string | null) {
		if (statusRefresh || !client.supports("sessions")) return;
		const state = store.getSnapshot();
		const before = pages.getSnapshot();
		// 轮询只查仍在运行或索引待回正的会话。相同 ID 可能在两个分区，只取一次，
		// 优先用最近覆盖多个分组。发送受理后的显式刷新还需覆盖原来处于 idle 的行。
		const requests = new Map<string, { depth: number; ids: Set<string>; previous: SessionSummary[] }>();
		const covered = new Set<string>();
		const collect = (slug: string, rows: SessionSummary[]) => {
			for (const [index, row] of rows.entries()) {
				if ((targets && !targets.has(row.session_id)) || covered.has(row.session_id)) continue;
				covered.add(row.session_id);
				const range = requests.get(slug) ?? { depth: 0, ids: new Set<string>(), previous: rows };
				range.ids.add(row.session_id);
				range.depth = index + 1;
				requests.set(slug, range);
			}
		};
		collect("", state.recent.sessions);
		for (const group of state.groups) collect(group.slug, group.sessions);
		if (!requests.size) return;
		const owner = new AbortController();
		statusRefresh = owner;
		try {
			const results = await Promise.allSettled(
				[...requests].map(async ([slug, range]) => {
					const result = await pages.readRange(slug, owner.signal, range.depth, {
						targets: range.ids,
						previous: range.previous,
					});
					return { slug, sessions: result.sessions, absent: result.cursor === null ? range.ids : [] };
				}),
			);
			if (owner.signal.aborted) return;
			// 仅完整遍历后仍然缺席的轮询目标可清理。执行中的当前会话优先信任实时相位。
			const canRemove = (id: string) =>
				targets?.has(id) && id !== executingId && !(id === previousChat?.sessionId && executing(previousChat.phase));
			const missing = new Set<string>();
			const rows = results.flatMap((result) => {
				if (result.status !== "fulfilled") return [];
				const { slug, sessions, absent } = result.value;
				if (!pages.unchanged(slug, before)) return [];
				for (const id of absent) if (canRemove(id)) missing.add(id);
				return sessions;
			});
			for (const row of rows) missing.delete(row.session_id);
			pages.applySummaries(rows, { before, missing });
		} finally {
			if (statusRefresh === owner) statusRefresh = undefined;
		}
	}
	return {
		...store,
		actions,
		reload,
		reloadGroups,
		refreshStatuses: () => refreshStatuses(),
		async checkAgent(slug: string) {
			agentCheck?.abort();
			const owner = new AbortController();
			agentCheck = owner;
			const agents = await client.agents(owner.signal);
			owner.signal.throwIfAborted();
			return agents.some((agent) => agent.slug === slug);
		},
		observeChat(state: { sessionId: string | null; phase: string; failed: boolean }) {
			const previous = previousChat;
			previousChat = state;
			if (
				(state.failed && (!previous?.failed || previous.sessionId !== state.sessionId)) ||
				(previous?.sessionId === state.sessionId && executing(previous.phase) && !executing(state.phase))
			)
				reload();
		},
		watchStatuses(sessionId: string | null, currentExecuting: boolean) {
			let timer: ReturnType<typeof setInterval> | undefined;
			const targets = new Set<string>();
			const track = (row: SessionSummary) => {
				// 审批恢复不触发目录重载，仍需等待索引从 requires_action 回正到 running。
				const live = row.status === "running" || row.status === "requires_action";
				if (row.session_id === sessionId && currentExecuting ? row.status !== "running" : live)
					targets.add(row.session_id);
			};
			const poll = () => void refreshStatuses(targets, currentExecuting ? sessionId : null);
			const reconcile = () => {
				const state = store.getSnapshot();
				targets.clear();
				state.sessions.forEach(track);
				state.recent.sessions.forEach(track);
				if (targets.size && !timer) {
					timer = setInterval(poll, 4000);
					poll();
				}
				if (!targets.size && timer) {
					clearInterval(timer);
					timer = undefined;
				}
			};
			const stop = store.subscribe(reconcile);
			reconcile();
			const unwatch = () => {
				stop();
				targets.clear();
				clearInterval(timer);
				subscriptions.delete(unwatch);
			};
			subscriptions.add(unwatch);
			return unwatch;
		},
		start() {
			reloadGroups();
			pages.load("");
		},
		rename: async (id: string, title: string) => {
			const detail = await client.renameSession(id, title);
			reload();
			return detail;
		},
		dispose() {
			agentCheck?.abort();
			statusRefresh?.abort();
			groups.dispose();
			pages.dispose();
			cache.clear();
			actions.dispose();
			for (const unsubscribe of subscriptions) unsubscribe();
		},
	};
}

/** Debouncing and pagination share the same cache implementation as the directory. */
export function createSessionSearch(client: KitClient, delayMs = 250) {
	const store = createObservable({ ...EMPTY_SESSION_PAGE, query: "", pending: false });
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pages: ReturnType<typeof createSessionPages> | undefined;
	let unsubscribe: (() => void) | undefined;
	let input = "";
	const update = () => store.set({ ...(pages?.page("") ?? EMPTY_SESSION_PAGE), query: input, pending: false });
	return {
		...store,
		setQuery(value: string) {
			const query = value.trim();
			if (query === input) return;
			input = query;
			clearTimeout(timer);
			unsubscribe?.();
			pages?.dispose();
			pages = undefined;
			store.set({ ...EMPTY_SESSION_PAGE, query, pending: Boolean(query) });
			if (!query) return;
			timer = setTimeout(() => {
				pages = createSessionPages(client, { query, limit: 50, label: "搜索会话" });
				unsubscribe = pages.subscribe(update);
				pages.load("");
			}, delayMs);
		},
		load: () => pages?.load(""),
		reload: () => pages?.reload(""),
		retry: () => pages?.retry(""),
		loadMore: () => pages?.loadMore(""),
		dispose() {
			clearTimeout(timer);
			unsubscribe?.();
			pages?.dispose();
		},
	};
}
