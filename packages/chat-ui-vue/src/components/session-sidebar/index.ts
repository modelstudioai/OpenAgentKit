import type { SessionSummary } from "@openagentkit/sdk/protocol";
import {
	computed,
	defineComponent,
	h,
	type PropType,
	type Ref,
	ref,
	Transition,
	type VNode,
	type VNodeChild,
	type VNodeRef,
	watch,
} from "vue";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { SessionList } from "../session-list/index.ts";
import { ErrorState } from "../states/index.ts";
import sessionSidebarStrings, { type SessionSidebarStrings } from "./strings.ts";

export { type SessionSidebarStrings, sessionSidebarStrings };

export type SessionSidebarSection = "groups" | "recent";

export interface SessionSidebarPage {
	sessions: SessionSummary[];
	initialized?: boolean;
	loading?: boolean;
	loadingMore?: boolean;
	hasMore?: boolean;
	error?: string | null;
	onLoad?: () => void;
	onRetry?: () => void;
	onLoadMore?: () => void;
}

export interface SessionSidebarGroup extends SessionSidebarPage {
	id: string;
	name: string;
	canCreate?: boolean;
}

export interface SessionSidebarEditing {
	id: string;
	section: SessionSidebarSection;
}

function GroupAvatar(name: string) {
	return h(
		"span",
		{
			"aria-hidden": "true",
			class:
				"grid size-5 shrink-0 place-items-center rounded-[var(--kit-radius-xs)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] text-[10px] font-semibold text-[var(--kit-fg-muted)]",
		},
		name.slice(0, 1),
	);
}

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
const HOVER_ROW =
	"transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)]";

function chevron(open: boolean) {
	return h(
		"svg",
		{
			"aria-hidden": "true",
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "2",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			class: `size-3.5 shrink-0 transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none ${open ? "rotate-90" : ""}`,
		},
		[h("path", { d: "m9 18 6-6-6-6" })],
	);
}

const GROUP_BODY =
	"relative ml-4.5 pl-2.5 before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:border-l before:border-[var(--kit-border)]";
const COUNT_WITH_ACTION =
	"mr-8 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:mr-0 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:group-hover/head:opacity-0 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:group-focus-within/head:opacity-0";

/** 折叠时立即退出键盘导航，过渡完成后卸载列表和菜单，分页数据仍保存在调用方。 */
function collapsibleRows(open: boolean, grouped: boolean, children: () => VNodeChild[]) {
	return h(
		Transition,
		{
			enterFromClass: "grid-rows-[0fr]!",
			leaveToClass: "grid-rows-[0fr]!",
			onBeforeLeave: (element: Element) => element.setAttribute("inert", ""),
			onBeforeEnter: (element: Element) => element.removeAttribute("inert"),
		},
		() =>
			open
				? h(
						"div",
						{
							class:
								"mt-0.5 grid grid-rows-[1fr] transition-[grid-template-rows] duration-[var(--kit-duration-base)] ease-[var(--kit-ease-out)] motion-reduce:transition-none",
						},
						[h("div", { class: `min-h-0 overflow-hidden ${grouped ? GROUP_BODY : ""}` }, children())],
					)
				: null,
	);
}

function SectionToggle(label: string | VNode, open: boolean, onToggle: () => void, children: () => VNodeChild[]) {
	return [
		h(
			"button",
			{
				type: "button",
				"aria-expanded": open,
				onClick: onToggle,
				class: `flex min-h-8 w-full cursor-pointer items-center gap-1 rounded-[var(--kit-radius-sm)] px-2 py-1.5 text-left text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] font-medium text-[var(--kit-fg-tertiary)] ${HOVER_ROW} hover:text-[var(--kit-fg)] ${FOCUS_RING}`,
			},
			[label, chevron(open)],
		),
		collapsibleRows(open, typeof label !== "string", children),
	];
}

/**
 * 触底自动加载：只在明确向下（滚动/滚轮/上滑）时补一页，事件与判定与 React 版一致。
 * 不做「渲染即触发」，否则结果不足一屏也会一路拉到底。
 */
function useLoadOnScroll(root: Ref<HTMLElement | null>) {
	// 分组、最近和检索共用一个滚动区域。只追踪仍挂载的分页按钮，失败和折叠时自动移除。
	const targets = new Map<string, { button: HTMLButtonElement; load: () => void }>();
	watch(root, (element, _, cleanup) => {
		if (!element) return;
		let top = element.scrollTop;
		let touchY: number | null = null;
		const atBottom = () => {
			if (!targets.size) return;
			const viewport = element.getBoundingClientRect();
			for (const { button, load } of targets.values()) {
				if (button.closest(":disabled, [inert]")) continue;
				const tail = button.getBoundingClientRect();
				if (tail.top <= viewport.bottom && tail.bottom >= viewport.top) load();
			}
		};
		const onScroll = () => {
			if (element.scrollTop > top) atBottom();
			top = element.scrollTop;
		};
		const onWheel = (event: WheelEvent) => {
			if (event.deltaY > 0) atBottom();
		};
		const onTouchStart = (event: TouchEvent) => {
			touchY = event.touches[0]?.clientY ?? null;
		};
		const onTouchEnd = (event: TouchEvent) => {
			const y = event.changedTouches[0]?.clientY;
			if (touchY !== null && y !== undefined && y < touchY) atBottom();
			touchY = null;
		};
		element.addEventListener("scroll", onScroll, { passive: true });
		element.addEventListener("wheel", onWheel, { passive: true });
		element.addEventListener("touchstart", onTouchStart, { passive: true });
		element.addEventListener("touchend", onTouchEnd, { passive: true });
		cleanup(() => {
			element.removeEventListener("scroll", onScroll);
			element.removeEventListener("wheel", onWheel);
			element.removeEventListener("touchstart", onTouchStart);
			element.removeEventListener("touchend", onTouchEnd);
		});
	});
	return (id: string, load: () => void): VNodeRef =>
		(button) => {
			if (button instanceof HTMLButtonElement) targets.set(id, { button, load });
			else targets.delete(id);
		};
}

/** 会话侧栏：搜索、智能体分组、最近会话与分页入口；具体数据与菜单由调用方注入。 */
export const SessionSidebar = defineComponent({
	name: "SessionSidebar",
	props: {
		groups: { type: Array as () => SessionSidebarGroup[], required: true },
		recent: { type: Object as () => SessionSidebarPage, required: true },
		loading: { type: Boolean, default: false },
		error: { type: String as PropType<string | null>, default: null },
		activeId: { type: String as PropType<string | null>, default: null },
		activeSection: { type: String as PropType<SessionSidebarSection>, default: undefined },
		activeStatus: { type: String as () => "running" | "attention" | "failed" | "completed", default: undefined },
		activeGroupId: { type: String as PropType<string | null>, default: null },
		searchInput: { type: String, default: "" },
		/** 搜索框触发模式：传入后搜索框渲染为打开检索弹窗的按钮（不再行内输入）；缺省保留行内输入。 */
		onOpenSearch: { type: Function as PropType<() => void>, default: undefined },
		/** 后端检索结果页；注入后搜索改由服务端覆盖全部历史会话，缺省回落为已加载行的本地过滤。 */
		search: { type: Object as PropType<SessionSidebarPage | null>, default: null },
		editing: { type: Object as () => SessionSidebarEditing | null, default: null },
		actionError: { type: String as PropType<string | null>, default: null },
		agentName: { type: Function as PropType<(slug: string) => string>, default: undefined },
		className: { type: String, default: undefined },
		strings: { type: Object as () => Partial<SessionSidebarStrings>, default: undefined },
	},
	emits: ["select", "new-chat", "search-input", "edited", "edit-end", "load-more", "dismiss-error", "reload"],
	setup(props, { slots, emit }) {
		const strings = computed(() => resolveStrings(sessionSidebarStrings, useKitLocale(), props.strings));
		const openGroups = ref(new Set<string>());
		const closedSections = ref(new Set<string>());

		const toggleSection = (id: string) => {
			const next = new Set(closedSections.value);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			closedSections.value = next;
		};
		const loadGroup = (id: string) => {
			const group = props.groups.find((item) => item.id === id);
			if (group && !group.initialized && !group.loading) group.onLoad?.();
		};
		const toggleGroup = (id: string) => {
			const next = new Set(openGroups.value);
			if (next.has(id)) next.delete(id);
			else {
				next.add(id);
				loadGroup(id);
			}
			openGroups.value = next;
		};
		const sectionOf = () => props.activeSection ?? "groups";
		// 等待目录返回后再展开目标组。轮询只更新行数据，不覆盖用户手动折叠的选择。
		const selectedGroup = computed(() => {
			if (props.editing?.section === "groups") {
				return props.groups.find((group) => group.sessions.some((s) => s.session_id === props.editing?.id))?.id;
			}
			if (sectionOf() !== "groups") return null;
			const id = props.activeGroupId;
			return props.groups.find((group) =>
				id ? group.id === id : props.activeId && group.sessions.some((s) => s.session_id === props.activeId),
			)?.id;
		});
		watch(
			[selectedGroup, () => props.activeId, sectionOf],
			([id, activeId, section]) => {
				if (!id && !activeId) return;
				closedSections.value.delete(id || section === "groups" ? "agents" : "recent");
				if (id) {
					openGroups.value.add(id);
					loadGroup(id);
				}
			},
			{ immediate: true },
		);

		const nameOf = (slug: string) => props.agentName?.(slug) ?? slug;
		const query = computed(() => props.searchInput.trim().toLowerCase());
		const filter = (sessions: SessionSummary[]) => {
			if (!query.value) return sessions;
			return sessions.filter((session) =>
				`${session.title ?? ""} ${nameOf(session.agent_slug)}`.toLowerCase().includes(query.value),
			);
		};
		/** 注入后端检索页时走服务端结果；只有没注入时才在已加载行里本地过滤（copy-in 场景的降级）。 */
		const searching = computed(() => props.searchInput.trim().length > 0);
		const showServerSearch = computed(() => searching.value && props.search != null);
		const collapsedSearchGroups = ref(new Set<string>());
		const scrollRoot = ref<HTMLElement | null>(null);
		const pageEnd = useLoadOnScroll(scrollRoot);
		/** 检索结果按 agent 分组：命中可能横跨多个智能体，分组头带条数，与目录分组同样是可折叠视图。 */
		const searchGroups = computed(() => {
			const byAgent = new Map<string, SessionSummary[]>();
			for (const session of props.search?.sessions ?? []) {
				const rows = byAgent.get(session.agent_slug) ?? [];
				rows.push(session);
				byAgent.set(session.agent_slug, rows);
			}
			return [...byAgent.entries()];
		});
		const toggleSearchGroup = (slug: string) => {
			const next = new Set(collapsedSearchGroups.value);
			if (next.has(slug)) next.delete(slug);
			else next.add(slug);
			collapsedSearchGroups.value = next;
		};
		const pageError = (message: string, onRetry?: () => void) =>
			h(ErrorState, { summary: strings.value.loadFailed, message, onRetry: onRetry ?? (() => emit("reload")) });
		// 已有行的后台刷新不插入占位，保持滚动高度稳定。
		const showPageStatus = (page: SessionSidebarPage) => page.loadingMore || (page.loading && !page.sessions.length);
		const pageStatus = (page: SessionSidebarPage) =>
			h(
				"p",
				{ role: "status", class: "px-2 py-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" },
				page.loadingMore
					? strings.value.loadingMore
					: format(strings.value.loadingTitle, { title: strings.value.sessionsTitle }),
			);
		const pageEmpty = (emptyText: string) =>
			h(
				"p",
				{ class: "px-2 py-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" },
				query.value ? strings.value.noMatchLoaded : emptyText,
			);
		const pageList = (section: SessionSidebarSection, sessions: SessionSummary[], ariaLabel: string) =>
			h(
				SessionList,
				{
					sessions,
					activeId: sectionOf() === section ? props.activeId : null,
					activeStatus: sectionOf() === section ? props.activeStatus : undefined,
					editingId: props.editing?.section === section ? props.editing.id : null,
					variant: "workspace",
					ariaLabel,
					onSelect: (session: SessionSummary) => emit("select", session, section),
					onEdited: (id: string, title: string) => emit("edited", id, title),
					onEditEnd: (id: string) => emit("edit-end", id),
				},
				{
					menu: slots.menu
						? (scope: { session: SessionSummary }) => slots.menu?.({ session: scope.session, section })
						: undefined,
				},
			);
		const pageLoadMore = (page: SessionSidebarPage, testId: string, load: () => void) =>
			h(
				"button",
				{
					ref: pageEnd(testId, load),
					type: "button",
					"data-testid": `${testId}-load-more`,
					disabled: page.loading || page.loadingMore,
					class: `flex w-full cursor-pointer items-center justify-center rounded-[var(--kit-radius-sm)] px-2 py-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] ${HOVER_ROW} hover:text-[var(--kit-fg)] disabled:cursor-wait disabled:opacity-50 ${FOCUS_RING}`,
					onClick: load,
				},
				strings.value.loadMore,
			);
		const pageBody = (
			page: SessionSidebarPage,
			section: SessionSidebarSection,
			sessions: SessionSummary[],
			ariaLabel: string,
			emptyText: string,
			groupId?: string,
		): VNodeChild[] => {
			const testId = groupId ? `group-sessions-${groupId}` : "recent-sessions";
			const children: VNodeChild[] = [];
			if (sessions.length > 0) children.push(pageList(section, sessions, ariaLabel));
			if (page.error) children.push(pageError(page.error, page.onRetry));
			else if (showPageStatus(page)) children.push(pageStatus(page));
			else if (sessions.length === 0) children.push(pageEmpty(emptyText));
			if (!query.value && page.hasMore && !page.error && !page.loadingMore) {
				children.push(
					pageLoadMore(page, testId, () => {
						if (page.onLoadMore) page.onLoadMore();
						else emit("load-more", groupId ? { section, groupId } : { section });
					}),
				);
			}
			return [h("div", { "data-testid": testId }, children)];
		};

		/** 检索过程提示：错误优先，其次加载态，都成立过且无结果才算「没有匹配」，避免把失败说成空。 */
		const searchNoticeNodes = (search: SessionSidebarPage) => {
			if (search.error) return [pageError(search.error, search.onRetry)];
			if (search.loading || search.loadingMore) return [pageStatus(search)];
			if (searchGroups.value.length === 0) {
				return [
					h(
						"p",
						{ class: "px-2 py-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" },
						strings.value.noMatch,
					),
				];
			}
			return [];
		};

		/** 后端检索结果：覆盖全部历史会话，按 agent 分组可折叠；行只读，游标加载更多与滚动触底并行。 */
		const searchResultsNodes = () => {
			const search = props.search;
			if (!search) return [];
			const children: VNodeChild[] = [
				h(
					"p",
					{ class: "px-2 pb-1 text-[length:var(--kit-text-caption)] font-medium text-[var(--kit-fg-tertiary)]" },
					strings.value.allSessions,
				),
			];
			for (const [slug, sessions] of searchGroups.value) {
				children.push(
					...SectionToggle(
						h("span", { class: "flex min-w-0 items-center gap-2", "data-testid": `search-agent-${slug}` }, [
							GroupAvatar(nameOf(slug)),
							h(
								"span",
								{ class: "min-w-0 flex-1 truncate text-[length:var(--kit-text-label)] font-medium" },
								nameOf(slug),
							),
							h(
								"span",
								{
									class: "shrink-0 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] tabular-nums",
								},
								String(sessions.length),
							),
						]),
						!collapsedSearchGroups.value.has(slug),
						() => toggleSearchGroup(slug),
						() => [
							h(SessionList, {
								key: slug,
								variant: "workspace",
								sessions,
								activeId: props.activeId,
								activeStatus: props.activeStatus,
								ariaLabel: format(strings.value.searchResultsAria, { name: nameOf(slug) }),
								onSelect: (session: SessionSummary) => emit("select", session, "groups"),
							}),
						],
					),
				);
			}
			children.push(...searchNoticeNodes(search));
			if (search.hasMore && !search.error && !search.loadingMore) {
				children.push(pageLoadMore(search, "session-search-results", () => search.onLoadMore?.()));
			}
			return [h("div", { "data-testid": "session-search-results" }, children)];
		};

		// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 侧栏按搜索、分组、最近与分页结构平铺，与 React 版保持同一阅读顺序
		return () => {
			const groupsOpen = !closedSections.value.has("agents");
			const visibleGroups =
				!groupsOpen || showServerSearch.value
					? []
					: query.value
						? props.groups.filter(
								(group) =>
									group.id.toLowerCase().includes(query.value) ||
									group.name.toLowerCase().includes(query.value) ||
									filter(group.sessions).length > 0,
							)
						: props.groups;
			const groupNodes: VNodeChild[] = [];
			const groupedIds = new Set<string>();
			for (const group of visibleGroups) {
				const open = openGroups.value.has(group.id);
				const rows = open ? filter(group.sessions) : [];
				if (!query.value) for (const row of rows) groupedIds.add(row.session_id);
				groupNodes.push(
					h("div", { key: `group:${group.id}` }, [
						h(
							"div",
							{
								class: `group/head relative flex min-w-0 items-center rounded-[var(--kit-radius-sm)] pr-1 ${HOVER_ROW}`,
							},
							[
								h(
									"button",
									{
										type: "button",
										"data-testid": `sidebar-group-${group.id}`,
										"aria-expanded": open,
										onClick: () => toggleGroup(group.id),
										class: `flex min-w-0 flex-1 cursor-pointer items-center rounded-[var(--kit-radius-sm)] pl-2 py-1.5 text-left ${FOCUS_RING}`,
									},
									[
										GroupAvatar(group.name),
										h(
											"span",
											{
												class:
													"mr-1 ml-2 min-w-0 flex-1 truncate text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)]",
												title: group.name,
											},
											group.name,
										),
										h("span", { class: "flex shrink-0 items-center text-[var(--kit-fg-muted)]" }, [
											h(
												"span",
												{
													title: group.initialized
														? format(strings.value.loadedCount, { count: group.sessions.length })
														: undefined,
													class: `min-w-8 shrink-0 text-center text-[length:var(--kit-text-caption)] tabular-nums transition-opacity duration-[var(--kit-duration-fast)] motion-reduce:transition-none ${group.canCreate === false ? "" : COUNT_WITH_ACTION}`,
												},
												group.initialized ? `${group.sessions.length}${group.hasMore ? "+" : ""}` : "",
											),
											h("span", { class: "flex w-8 items-center justify-center" }, [chevron(open)]),
										]),
									],
								),
								group.canCreate === false
									? null
									: h(
											"button",
											{
												type: "button",
												"data-testid": `sidebar-group-new-${group.id}`,
												"aria-label": format(strings.value.newInGroup, { name: group.name }),
												title: format(strings.value.newInGroup, { name: group.name }),
												onClick: () => emit("new-chat", group.id),
												class: `absolute right-9 grid size-8 cursor-pointer place-items-center rounded-[var(--kit-radius-xs)] text-[var(--kit-fg-muted)] transition-[opacity,color] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-fg)] ${FOCUS_RING} [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:opacity-0 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:pointer-events-none group-hover/head:opacity-100 group-hover/head:pointer-events-auto group-focus-within/head:opacity-100 group-focus-within/head:pointer-events-auto`,
											},
											[
												h(
													"svg",
													{
														"aria-hidden": "true",
														viewBox: "0 0 24 24",
														fill: "none",
														stroke: "currentColor",
														"stroke-width": "1.5",
														class: "size-3.5",
													},
													[h("path", { d: "M12 5v14M5 12h14", "stroke-linecap": "round" })],
												),
											],
										),
							],
						),
						collapsibleRows(open, true, () =>
							pageBody(
								group,
								"groups",
								rows,
								format(strings.value.listAria, { name: group.name }),
								format(strings.value.emptyTitle, { title: strings.value.sessionsTitle }),
								group.id,
							),
						),
					]),
				);
			}

			const recentBody = () => {
				const matched = filter(props.recent.sessions);
				const rows = matched.filter(
					({ session_id: id }) =>
						!groupedIds.has(id) ||
						(sectionOf() === "recent" && props.activeId === id) ||
						(props.editing?.section === "recent" && props.editing.id === id),
				);
				const empty = matched.length
					? (strings.value.alreadyShown ?? strings.value.firstUseHint)
					: strings.value.firstUseHint;
				return pageBody(props.recent, "recent", rows, strings.value.recentSessions, empty);
			};
			const groupsEmpty = props.groups.length === 0;
			const groupsContent: VNodeChild[] = groupsEmpty
				? [
						h(
							"p",
							{
								role: props.loading ? "status" : undefined,
								class: "px-2 py-4 text-[length:var(--kit-text-caption)] leading-relaxed text-[var(--kit-fg-muted)]",
							},
							props.loading
								? strings.value.loadingSessions
								: [strings.value.firstUse, h("span", { class: "mt-1 block" }, strings.value.firstUseHint)],
						),
					]
				: visibleGroups.length === 0
					? [
							h(
								"p",
								{ class: "px-2 py-4 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" },
								strings.value.noMatchShort,
							),
						]
					: groupNodes;

			return h(
				"aside",
				{
					"data-testid": "experience-sidebar",
					class: `flex min-h-0 w-full shrink-0 flex-col [contain:inline-size] text-[var(--kit-nav-fg)] border-r border-[var(--kit-border-subtle)] bg-[var(--kit-bg-subtle)] md:w-[var(--kit-sidebar-width)] ${props.className ?? ""}`,
				},
				[
					slots.header?.(),
					h("div", { class: "shrink-0 px-3 pt-1.5 pb-3" }, [
						props.onOpenSearch
							? h(
									"button",
									{
										type: "button",
										"data-testid": "sidebar-search-trigger",
										onClick: () => props.onOpenSearch?.(),
										class: `flex w-full cursor-pointer items-center gap-2 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] px-2.5 py-1.5 text-left transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:border-[var(--kit-border)] ${FOCUS_RING}`,
									},
									[
										h(
											"svg",
											{
												"aria-hidden": "true",
												viewBox: "0 0 24 24",
												fill: "none",
												stroke: "currentColor",
												"stroke-width": "1.5",
												class: "size-3.5 shrink-0 text-[var(--kit-fg-muted)]",
											},
											[
												h("circle", { cx: "10.5", cy: "10.5", r: "6.5" }),
												h("path", { d: "m16 16 4 4", "stroke-linecap": "round" }),
											],
										),
										h(
											"span",
											{
												class: "min-w-0 flex-1 truncate text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]",
											},
											strings.value.searchPlaceholder,
										),
									],
								)
							: h(
									"div",
									{
										class:
											"flex items-center gap-2 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] px-2.5 py-1.5 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-within:border-[var(--kit-border)]",
									},
									[
										h(
											"svg",
											{
												"aria-hidden": "true",
												viewBox: "0 0 24 24",
												fill: "none",
												stroke: "currentColor",
												"stroke-width": "1.5",
												class: "size-3.5 shrink-0 text-[var(--kit-fg-muted)]",
											},
											[
												h("circle", { cx: "10.5", cy: "10.5", r: "6.5" }),
												h("path", { d: "m16 16 4 4", "stroke-linecap": "round" }),
											],
										),
										h("input", {
											type: "search",
											"data-testid": "sidebar-search",
											value: props.searchInput,
											placeholder: strings.value.searchPlaceholder,
											"aria-label": strings.value.searchPlaceholder,
											class:
												"min-w-0 flex-1 border-none bg-transparent text-[length:var(--kit-text-label)] outline-none placeholder:text-[var(--kit-fg-muted)]",
											onInput: (event: Event) => emit("search-input", (event.target as HTMLInputElement).value),
										}),
									],
								),
					]),
					props.actionError
						? h(
								"div",
								{
									role: "alert",
									class:
										"mx-3 mb-2 flex items-start gap-2 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg)] p-2 text-[length:var(--kit-text-caption)] text-[var(--kit-danger)]",
								},
								[
									h("span", { class: "min-w-0 flex-1" }, props.actionError),
									h(
										"button",
										{
											type: "button",
											"aria-label": strings.value.closeError,
											class: `shrink-0 ${FOCUS_RING}`,
											onClick: () => emit("dismiss-error"),
										},
										"✕",
									),
								],
							)
						: null,
					h(
						"div",
						{
							ref: scrollRoot,
							"data-testid": "session-directory-scroll",
							"data-session-scroll": "",
							class: "min-h-0 flex-1 overflow-y-auto px-3 pb-3",
						},
						showServerSearch.value
							? searchResultsNodes()
							: [
									h("div", { key: "directory" }, [
										props.error ? pageError(props.error) : null,
										...(!props.error || !groupsEmpty
											? SectionToggle(
													strings.value.agents,
													groupsOpen,
													() => toggleSection("agents"),
													() => groupsContent,
												)
											: []),
										h(
											"div",
											{ class: "mt-3" },
											SectionToggle(
												strings.value.recent,
												!closedSections.value.has("recent"),
												() => toggleSection("recent"),
												recentBody,
											),
										),
									]),
								],
					),
					slots.footer?.(),
				],
			);
		};
	},
});
