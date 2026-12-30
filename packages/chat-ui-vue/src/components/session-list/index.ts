import type { SessionSummary } from "@openagentkit/sdk/protocol";
import { computed, defineComponent, h, onMounted, type PropType, ref, type VNode, watch } from "vue";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { Tooltip } from "../tooltip/index.ts";
import sessionListStrings, { type SessionListStrings } from "./strings.ts";

export { type SessionListStrings, sessionListStrings };

/** 运行中为旋转弧线，审批与异常为浅色文字徽标，已完成为圆点。 */
type StatusMark = "running" | "attention" | "failed" | "completed";

const STATUS_MARKS: Record<StatusMark, { kind: "loader" | "badge" | "dot"; className?: string }> = {
	running: { kind: "loader", className: "text-[var(--kit-focus)]" },
	attention: { kind: "badge", className: "bg-[var(--kit-warning)] text-[var(--kit-badge-fg)]" },
	failed: { kind: "badge", className: "bg-[var(--kit-danger)] text-[var(--kit-danger-fg)]" },
	completed: { kind: "dot", className: "bg-[var(--kit-success)]" },
};

const WORKSPACE_MARKS: typeof STATUS_MARKS = {
	...STATUS_MARKS,
	attention: { kind: "badge", className: "bg-[var(--kit-warning)]/15 text-[var(--kit-warning-fg)]" },
	failed: { kind: "badge", className: "bg-[var(--kit-danger-bg)] text-[var(--kit-danger)]" },
};

const SESSION_STATUS_MARKS: Record<string, StatusMark> = {
	running: "running",
	requires_action: "attention",
	failed: "failed",
};

function rowMark(active: boolean, activeStatus: StatusMark | undefined, status: string | undefined) {
	const indexMark = status ? SESSION_STATUS_MARKS[status] : undefined;
	if (active && activeStatus) return activeStatus;
	return indexMark;
}

/** 侧栏搜索：按展示标题（title 回退 agent_slug）不区分大小写匹配。 */
export function filterSessions(sessions: SessionSummary[], keyword: string): SessionSummary[] {
	const q = keyword.trim().toLowerCase();
	if (!q) return sessions;
	return sessions.filter((session) => (session.title || session.agent_slug || "").toLowerCase().includes(q));
}

const focusClass = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
const editFocusClass = "outline-none focus-visible:border-[var(--kit-focus)]";

const MENU_REVEAL =
	"[@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:opacity-0 group-hover/session:opacity-100 group-focus-within/session:opacity-100 has-[[data-state=open]]:opacity-100";
// 细指针下菜单和状态共用一格，按较宽者占位；触屏两者并排常显。
const SHARED_MARK =
	"pointer-events-none col-start-2 row-start-1 flex min-w-8 shrink-0 self-center items-center justify-center transition-opacity duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:group-hover/session:opacity-0 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:group-focus-within/session:opacity-0 [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:group-has-[[data-state=open]]/session:opacity-0";

function sessionItemClasses(workspace: boolean, active: boolean, shared: boolean) {
	if (!workspace) {
		return {
			row: `mb-0.5 flex w-full items-center gap-1 rounded-[var(--kit-radius-sm)] px-2.5 py-1.5 text-[length:var(--kit-text-label)] ${
				active
					? "bg-[var(--kit-nav-active)] font-medium"
					: "hover:bg-[var(--kit-surface)] has-[[data-state=open]]:bg-[var(--kit-surface)]"
			}`,
			select: "min-w-0 flex-1 text-left",
			edit: `min-w-0 flex-1 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-2 py-1 text-[length:var(--kit-text-label)] ${editFocusClass}`,
			actions:
				"flex size-7 shrink-0 items-center justify-center rounded opacity-60 transition-opacity duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:opacity-100 has-[[data-state=open]]:opacity-100",
		};
	}
	return {
		row: `group/session relative mb-0.5 flex w-full items-stretch pr-1 rounded-[var(--kit-radius-sm)] text-[length:var(--kit-text-label)] ${
			active
				? "bg-[var(--kit-nav-active)] font-medium text-[var(--kit-nav-fg-strong)]"
				: "hover:bg-[var(--kit-nav-active)]/50 has-[[data-state=open]]:bg-[var(--kit-nav-active)]/50"
		}${
			shared
				? " grid-cols-[minmax(0,1fr)_auto] [@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:grid"
				: ""
		}`,
		select: `min-w-0 flex-1 cursor-pointer rounded-[var(--kit-radius-sm)] px-2 py-1.5 text-left leading-[var(--kit-leading-label)] ${focusClass}`,
		edit: `min-w-0 flex-1 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-2 py-1.25 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] ${editFocusClass}`,
		actions: `flex col-start-2 row-start-1 min-w-8 shrink-0 items-center justify-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-opacity duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none ${
			active && !shared ? "" : MENU_REVEAL
		}`,
	};
}

const RenameInput = defineComponent({
	name: "SessionRenameInput",
	props: {
		title: { type: String, required: true },
		className: { type: String, required: true },
		renameAria: { type: String, required: true },
	},
	emits: ["finish"],
	setup(props, { emit }) {
		const input = ref<HTMLInputElement | null>(null);
		let finished = false;
		const finish = (next: string | null) => {
			if (finished) return;
			finished = true;
			emit("finish", next);
		};
		onMounted(() => {
			input.value?.focus();
			input.value?.select();
		});
		return () =>
			h("input", {
				ref: input,
				type: "text",
				value: props.title,
				"aria-label": props.renameAria,
				class: props.className,
				onBlur: () => finish(input.value?.value ?? null),
				onKeydown: (event: KeyboardEvent) => {
					if (event.key === "Enter") finish(input.value?.value ?? null);
					if (event.key === "Escape") {
						event.preventDefault();
						finish(null);
					}
				},
			});
	},
});

const WINDOW_THRESHOLD = 40;
const INITIAL_ROWS = 24;
const OVERSCAN = 6;
// 首屏按 34px 行高 + 2px 行距估算，挂载后使用主题及宿主实际尺寸。
const INITIAL_PITCH = 36;

function listTop(root: HTMLElement, list: HTMLElement) {
	return root === list
		? root.scrollTop
		: root.getBoundingClientRect().top + root.clientTop - list.getBoundingClientRect().top;
}

function revealRow(root: HTMLElement, top: number, index: number, pitch: number) {
	const y = index * pitch - top;
	const delta = y < 0 ? y : Math.max(0, y + pitch - root.clientHeight);
	if (Math.abs(delta) < 1) return true;
	const next = root.scrollTop + delta;
	root.scrollTop = next;
	return Math.abs(next - root.scrollTop) < 1;
}

function measurePitch(list: HTMLElement) {
	const row = list.querySelector<HTMLElement>("[data-session-row]");
	return row ? row.getBoundingClientRect().height + (Number.parseFloat(getComputedStyle(row).marginBottom) || 0) : 0;
}

/** 工作区使用目录的共享滚动容器。选中项首次出现时只滚该容器，状态刷新不打断手动浏览。 */
function useSessionWindow(props: {
	variant: string;
	sessions: SessionSummary[];
	activeId: string | null;
	editingId: string | null;
}) {
	const nav = ref<HTMLElement | null>(null);
	const windowed = computed(() => props.variant === "workspace" && props.sessions.length > WINDOW_THRESHOLD);
	const focused = ref<string | null>(null);
	const range = ref({ start: 0, end: INITIAL_ROWS, pitch: INITIAL_PITCH });
	const indexOf = (id: string | null) => (id ? props.sessions.findIndex((row) => row.session_id === id) : -1);
	const active = computed(() => indexOf(props.activeId));
	const editing = computed(() => indexOf(props.editingId));
	const target = computed(() => (editing.value >= 0 ? editing.value : active.value));
	const targetId = computed(() => props.sessions[target.value]?.session_id);
	const setWindow = (top: number, height: number, pitch: number) => {
		const count = props.sessions.length;
		const start = Math.max(0, Math.min(count, Math.floor(top / pitch)) - OVERSCAN);
		const end = Math.min(count, Math.max(0, Math.ceil((top + height) / pitch)) + OVERSCAN);
		const prev = range.value;
		if (prev.start !== start || prev.end !== end || pitch !== prev.pitch) range.value = { start, end, pitch };
	};

	watch(
		[nav, () => props.variant, windowed],
		([list, variant, virtual], _, cleanup) => {
			if (!list || variant !== "workspace") return;
			const root = list.closest<HTMLElement>("[data-session-scroll]") ?? list;
			let frame = 0;
			let reveal = Boolean(targetId.value);
			let pitch = measurePitch(list) || range.value.pitch;
			const sync = () => {
				frame = 0;
				const viewportHeight = root.clientHeight;
				if (!viewportHeight || (!virtual && !reveal)) return;
				let top = listTop(root, list);
				if (reveal && target.value >= 0) {
					reveal = !revealRow(root, top, target.value, pitch);
					top = listTop(root, list);
				}
				if (virtual) setWindow(top, viewportHeight, pitch);
			};
			const schedule = () => {
				if (!frame && (virtual || reveal)) frame = requestAnimationFrame(sync);
			};
			const stop = watch(
				[targetId, () => props.sessions.length],
				([id], [previousId]) => {
					if (previousId !== id) reveal = Boolean(id);
					if (frame) cancelAnimationFrame(frame);
					sync();
				},
				{ flush: "post" },
			);
			const resize = () => {
				pitch = measurePitch(list) || pitch;
				schedule();
			};
			const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
			observer?.observe(root);
			if (root !== list && root.firstElementChild) observer?.observe(root.firstElementChild);
			if (virtual) root.addEventListener("scroll", schedule, { passive: true });
			sync();
			cleanup(() => {
				stop();
				if (frame) cancelAnimationFrame(frame);
				root.removeEventListener("scroll", schedule);
				observer?.disconnect();
			});
		},
		{ flush: "post" },
	);

	// 分开保留选中、编辑和焦点附近的行。窗口外的焦点仍可用 Tab 和 Shift+Tab 移到相邻会话。
	const visible = computed(() => {
		if (!windowed.value) return null;
		const indexes = new Set([active.value, editing.value]);
		const interaction = indexOf(focused.value);
		if (interaction >= 0) {
			indexes.add(interaction - 1);
			indexes.add(interaction);
			indexes.add(interaction + 1);
		}
		indexes.delete(-1);
		for (let i = range.value.start; i < range.value.end; i++) indexes.add(i);
		return [...indexes].sort((a, b) => a - b);
	});
	const renderRows = (render: (session: SessionSummary) => VNode) => {
		if (!visible.value) return props.sessions.map(render);
		const nodes: VNode[] = [];
		let cursor = 0;
		const pad = (end: number) => {
			const height = (end - cursor) * range.value.pitch;
			// 不能复用起点不同的占位块，浏览器会把它当滚动锚点并额外移动首屏行数。
			if (height > 0)
				nodes.push(
					h("div", {
						key: `gap:${props.sessions[cursor]?.session_id}`,
						"aria-hidden": "true",
						class: "[overflow-anchor:none]",
						style: { height: `${height}px` },
					}),
				);
		};
		for (const index of visible.value) {
			const session = props.sessions[index];
			if (!session) continue;
			pad(index);
			nodes.push(render(session));
			cursor = index + 1;
		}
		pad(props.sessions.length);
		return nodes;
	};
	return { nav, focused, renderRows };
}

/** 会话列表只负责展示与操作槽；行尾菜单由调用方通过 #menu 插槽构造。 */
export const SessionList = defineComponent({
	name: "SessionList",
	props: {
		sessions: { type: Array as () => SessionSummary[], required: true },
		activeId: { type: String as PropType<string | null>, default: null },
		activeStatus: { type: String as PropType<"running" | "attention" | "failed" | "completed">, default: undefined },
		editingId: { type: String as PropType<string | null>, default: null },
		variant: { type: String as () => "default" | "workspace", default: "default" },
		ariaLabel: { type: String, default: undefined },
		className: { type: String, default: undefined },
		strings: { type: Object as () => Partial<SessionListStrings>, default: undefined },
	},
	emits: ["select", "edited", "edit-end"],
	setup(props, { slots, emit }) {
		const strings = computed(() => resolveStrings(sessionListStrings, useKitLocale(), props.strings));
		const { nav, focused, renderRows } = useSessionWindow(props);
		const finishEditing = (session: SessionSummary, title: string, next: string | null) => {
			if (next !== null) {
				const trimmed = next.trim().slice(0, 120);
				if (trimmed && trimmed !== title) emit("edited", session.session_id, trimmed);
			}
			emit("edit-end", session.session_id);
		};
		return () => {
			return h(
				"nav",
				{
					ref: nav,
					class: `min-h-0 flex-1 overflow-y-auto ${props.variant === "workspace" ? "pb-1.5" : "px-2 pb-3"} ${props.className ?? ""}`,
					"aria-label": props.ariaLabel ?? strings.value.aria,
				},
				[
					props.sessions.length === 0
						? h(
								"p",
								{ class: "p-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]" },
								strings.value.empty,
							)
						: null,
					// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 行渲染按状态标记与编辑态平铺，拆分反而割裂阅读顺序
					...renderRows((session) => {
						const active = session.session_id === props.activeId;
						const editing = session.session_id === props.editingId;
						const title = session.title || session.agent_slug;
						const markKey = rowMark(active, props.activeStatus, session.status);
						const workspace = props.variant === "workspace";
						const mark = markKey ? (workspace ? WORKSPACE_MARKS : STATUS_MARKS)[markKey] : undefined;
						const shared = Boolean(workspace && mark && slots.menu && !editing);
						const itemClasses = sessionItemClasses(workspace, active, shared);
						const markLabel = markKey ? strings.value.status[markKey] : undefined;
						const markNode = mark
							? h(
									"span",
									{
										role: "img",
										"aria-label": markLabel,
										title: markLabel,
										"data-slot": shared ? "mark" : undefined,
										class: shared ? SHARED_MARK : "mr-1 flex shrink-0 self-center",
									},
									mark.kind === "loader"
										? [
												// 设计稿 loader-2：14px 盒内 3/4 弧、约 1px 描边（viewBox 24 按 14px 渲染取 2）。
												h(
													"svg",
													{
														viewBox: "0 0 24 24",
														fill: "none",
														stroke: "currentColor",
														"aria-hidden": "true",
														class: `size-3.5 motion-safe:animate-spin ${mark.className ?? ""}`,
													},
													[
														h("path", {
															d: "M12 2a10 10 0 1 0 10 10",
															"stroke-width": "2",
															"stroke-linecap": "round",
														}),
													],
												),
											]
										: mark.kind === "badge"
											? [
													h(
														"span",
														{
															class: `flex h-4.5 min-w-8 shrink-0 items-center justify-center rounded-[var(--kit-radius-xs)] px-1 text-[length:var(--kit-text-meta)] font-medium whitespace-nowrap ${mark.className ?? ""}`,
														},
														markLabel,
													),
												]
											: [
													h("span", {
														"aria-hidden": "true",
														class: `size-1.5 rounded-full ring-1 ring-[var(--kit-surface)] ${mark.className ?? ""}`,
													}),
												],
								)
							: session.status === "archived"
								? h(
										"span",
										{
											class:
												"shrink-0 self-center pr-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]",
										},
										strings.value.archived,
									)
								: null;
						const rowProps = {
							key: session.session_id,
							class: itemClasses.row,
							"data-session-row": session.session_id,
							onFocusin: () => {
								focused.value = session.session_id;
							},
						};
						return h("div", rowProps, [
							editing
								? h(RenameInput, {
										title,
										className: itemClasses.edit,
										renameAria: strings.value.renameAria,
										onFinish: (next: string | null) => finishEditing(session, title, next),
									})
								: h(
										"button",
										{
											type: "button",
											"aria-current": active ? "true" : undefined,
											class: itemClasses.select,
											onClick: () => emit("select", session),
										},
										[
											h(
												Tooltip,
												{ className: "block truncate", overflowOnly: true },
												{ default: () => title, content: () => title },
											),
										],
									),
							markNode,
							!editing && slots.menu ? h("div", { class: itemClasses.actions }, [slots.menu({ session })]) : null,
						]);
					}),
				],
			);
		};
	},
});
