import type { SessionSummary } from "@openagentkit/sdk/protocol";
import { computed, defineComponent, h, onMounted, type PropType, ref } from "vue";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { Tooltip } from "../tooltip/index.ts";
import sessionListStrings, { type SessionListStrings } from "./strings.ts";

export { type SessionListStrings, sessionListStrings };

/** 行内状态标记取值是中性展示词，形态按设计稿分三式：运行中是 loader 弧线（蓝取 `--kit-focus`，
 * 百炼蓝只保留给聚焦/热力类高亮），审批与异常是实色文字徽标，已完成是白描边圆点。徽标底色用
 * `--kit-warning`/`--kit-danger` 本体色，文字统一反白 `--kit-badge-fg`——`-fg` 语义色是给浅底
 * 深字的对比色，实色胶囊上读不出。 */
type StatusMark = "running" | "attention" | "failed" | "completed";

const STATUS_MARKS: Record<StatusMark, { kind: "loader" | "badge" | "dot"; className?: string }> = {
	running: { kind: "loader", className: "text-[var(--kit-focus)]" },
	attention: { kind: "badge", className: "bg-[var(--kit-warning)] text-[var(--kit-badge-fg)]" },
	failed: { kind: "badge", className: "bg-[var(--kit-danger)] text-[var(--kit-danger-fg)]" },
	completed: { kind: "dot", className: "bg-[var(--kit-success)]" },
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

function sessionItemClasses(workspace: boolean, active: boolean) {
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
		// 菜单打开时 Radix 给 body 加 pointer-events:none，行 hover 与 group-hover 同时失效，
		// 靠触发钮的 data-state=open 把行底色与操作槽钉在 hover 视觉上（对齐 React 版）。
		row: `group/session mb-1 flex w-full items-stretch rounded-[var(--kit-radius-sm)] text-[length:var(--kit-text-label)] ${
			active
				? "bg-[var(--kit-nav-active)] font-medium"
				: "hover:bg-[var(--kit-nav-active)]/50 has-[[data-state=open]]:bg-[var(--kit-nav-active)]/50"
		}`,
		select: `min-h-8 min-w-0 flex-1 cursor-pointer rounded-[var(--kit-radius-sm)] px-3 py-1.5 text-left ${focusClass}`,
		edit: `min-h-8 min-w-0 flex-1 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 py-1.5 text-[length:var(--kit-text-label)] ${editFocusClass}`,
		actions: `flex w-9 shrink-0 items-center justify-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-opacity duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none ${
			active
				? ""
				: "[@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]:opacity-0 group-hover/session:opacity-100 group-focus-within/session:opacity-100 has-[[data-state=open]]:opacity-100"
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
					class: `min-h-0 flex-1 overflow-y-auto px-2 pb-3 ${props.className ?? ""}`,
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
					...props.sessions.map((session) => {
						const active = session.session_id === props.activeId;
						const editing = session.session_id === props.editingId;
						const title = session.title || session.agent_slug;
						const itemClasses = sessionItemClasses(props.variant === "workspace", active);
						const markKey = rowMark(active, props.activeStatus, session.status);
						const mark = markKey ? STATUS_MARKS[markKey] : undefined;
						const markLabel = markKey ? strings.value.status[markKey] : undefined;
						const markNode = mark
							? h(
									"span",
									{
										role: "img",
										"aria-label": markLabel,
										title: markLabel,
										class: "mr-1 flex shrink-0 self-center",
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
															class: `flex h-4.5 items-center rounded-[var(--kit-radius-xs)] px-1.25 text-[length:var(--kit-text-meta)] font-medium ${mark.className ?? ""}`,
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
						return h("div", { key: session.session_id, class: itemClasses.row }, [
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
