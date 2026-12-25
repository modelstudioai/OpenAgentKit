import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { computed, defineComponent, h, type PropType, ref, useId, watch } from "vue";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { useKitPortalContainer } from "../kit-portal/index.ts";
import { ProcessSpinner } from "../process/step/index.ts";
import { ErrorState } from "../states/index.ts";
import sessionSearchStrings, { type SessionSearchStrings } from "./strings.ts";

export { type SessionSearchStrings, sessionSearchStrings };

export interface SessionSearchItem {
	/** 会话稳定 id：既是选回调用方的定位键，也参与行内标记的 DOM id。 */
	id: string;
	title: string;
	/** 次要信息（如归属智能体展示名）；缺省不渲染该列。 */
	meta?: string;
	/** 右侧时间文案，由调用方按业务时区格式化。 */
	date?: string;
}

const KBD_CLASS =
	"hidden h-6 items-center rounded-[var(--kit-radius-chip)] sm:flex bg-[var(--kit-nav-active)] px-2 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)]";
const HINT_CLASS =
	"text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]";
const STATUS_CLASS = "px-3 py-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]";

function searchGlyph() {
	return h(
		"svg",
		{
			"aria-hidden": "true",
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			class: "size-4 shrink-0 text-[var(--kit-fg-muted)]",
		},
		[h("circle", { cx: "10.5", cy: "10.5", r: "6.5" }), h("path", { d: "m16 16 4 4", "stroke-linecap": "round" })],
	);
}

function chevronGlyph(d: string) {
	return h(
		"svg",
		{
			"aria-hidden": "true",
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			class: "size-3",
		},
		[h("path", { d, "stroke-linecap": "round", "stroke-linejoin": "round" })],
	);
}

/** 搜索弹窗（设计稿 252:29829）：遮罩 + 24px 圆角白卡，检索框、桌面提示与结果行，窄屏改用两行显示标题和元信息；
 * 键盘走 combobox/listbox 约定（↑↓ 移动、Enter 打开），焦点常驻输入框经 activedescendant 标注。 */
export const SessionSearchDialog = defineComponent({
	name: "SessionSearchDialog",
	props: {
		open: { type: Boolean, required: true },
		/** 受控查询词：输入框变更逐字符回传，检索节奏（防抖、取消）归调用方。 */
		query: { type: String, required: true },
		items: { type: Array as PropType<SessionSearchItem[]>, required: true },
		loading: { type: Boolean, default: false },
		loadingMore: { type: Boolean, default: false },
		hasMore: { type: Boolean, default: false },
		error: { type: String as PropType<string | null>, default: null },
		className: { type: String, default: undefined },
		strings: { type: Object as () => Partial<SessionSearchStrings>, default: undefined },
	},
	emits: ["update:open", "query-change", "select", "retry", "load-more"],
	setup(props, { emit, slots }) {
		const strings = computed(() => resolveStrings(sessionSearchStrings, useKitLocale(), props.strings));
		const listId = useId();
		const active = ref(0);
		const index = computed(() => (props.items.length === 0 ? -1 : Math.min(active.value, props.items.length - 1)));
		const activeItem = computed(() => (index.value >= 0 ? props.items[index.value] : undefined));
		const activeId = computed(() => (activeItem.value ? `${listId}-opt-${activeItem.value.id}` : undefined));
		const searching = computed(() => props.loading && !props.loadingMore && !props.error);
		const showEmpty = computed(() => props.items.length === 0 && (!searching.value || slots.empty));
		watch(
			() => [props.open, props.query] as const,
			() => {
				active.value = 0;
			},
		);
		watch(activeId, (id) => {
			if (id) document.getElementById(id)?.scrollIntoView({ block: "nearest" });
		});
		const choose = (item: SessionSearchItem) => {
			if (searching.value) return;
			emit("select", item);
			emit("update:open", false);
		};
		const moveActive = (step: number) => {
			if (props.items.length > 0) active.value = (index.value + step) % props.items.length;
		};
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing) return;
			if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return;
			event.preventDefault();
			if (searching.value) return;
			if (event.key === "Enter") {
				if (activeItem.value) choose(activeItem.value);
				return;
			}
			moveActive(event.key === "ArrowDown" ? 1 : props.items.length - 1);
		};

		function renderNotices() {
			if (props.error) {
				return [
					h("div", { class: "pt-2" }, [
						h(ErrorState, { summary: strings.value.loadFailed, message: props.error, onRetry: () => emit("retry") }),
					]),
				];
			}
			if (props.loadingMore) return [h("p", { role: "status", class: STATUS_CLASS }, strings.value.loadingMore)];
			if (showEmpty.value) {
				return [
					slots.empty?.() ??
						h(
							"p",
							{ class: STATUS_CLASS },
							props.query.trim() ? strings.value.empty : (strings.value.emptyRecent ?? strings.value.empty),
						),
				];
			}
			if (props.hasMore && !props.loading && props.items.length > 0) {
				return [
					h(
						"button",
						{
							type: "button",
							"data-testid": "session-search-load-more",
							onClick: () => emit("load-more"),
							class:
								"flex w-full cursor-pointer items-center justify-center rounded-[var(--kit-radius-sm)] px-2 py-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-wait disabled:opacity-50",
						},
						strings.value.loadMore,
					),
				];
			}
			return [];
		}

		return () => {
			const rows = () =>
				props.items.map((item, i) =>
					h(
						"button",
						{
							key: item.id,
							type: "button",
							disabled: searching.value,
							tabindex: -1,
							id: `${listId}-opt-${item.id}`,
							role: "option",
							"aria-selected": i === index.value,
							"data-testid": "session-search-item",
							onClick: () => choose(item),
							// 悬停即选中（command palette 约定）：高亮跟随指针，行退出焦点链（tabindex -1）。
							onMousemove: () => {
								active.value = i;
							},
							class: `grid min-h-11 w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-[var(--kit-radius-panel)] px-3 py-1.5 text-left sm:flex sm:gap-4 sm:py-0 ${
								i === index.value ? "bg-[var(--kit-nav-active)] shadow-[inset_0_0_0_1px_var(--kit-border)]" : ""
							}`,
						},
						[
							h(
								"span",
								{
									class:
										"col-span-full min-w-0 flex-1 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)]",
								},
								item.title,
							),
							// 桌面行内限制智能体名称宽度，窄屏与日期同列在标题下方。
							item.meta ? h("span", { class: `truncate sm:max-w-[50%] ${HINT_CLASS}` }, item.meta) : null,
							item.date
								? h("span", { class: `col-start-2 row-start-2 shrink-0 tabular-nums ${HINT_CLASS}` }, item.date)
								: null,
						],
					),
				);

			return h(DialogRoot, { open: props.open, "onUpdate:open": (open: boolean) => emit("update:open", open) }, () => [
				h(DialogPortal, { to: useKitPortalContainer() ?? undefined }, () => [
					h(
						DialogOverlay,
						{
							class:
								"fixed inset-0 z-50 grid place-items-center bg-[var(--kit-overlay)] p-4 backdrop-blur-sm [animation:var(--kit-animate-overlay-in)]",
						},
						() => [
							h(
								DialogContent,
								{
									"aria-describedby": undefined,
									"data-testid": "session-search-dialog",
									class: `flex max-h-[min(696px,85vh)] w-full min-w-0 max-w-[720px] flex-col gap-4 overflow-hidden rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-5 py-4 text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] [animation:var(--kit-animate-dialog-in)] ${props.className ?? ""}`,
								},
								() => [
									h(DialogTitle, { class: "sr-only" }, () => strings.value.title),
									h(
										"div",
										{
											class:
												"flex h-10 shrink-0 items-center gap-2 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none",
										},
										[
											searchGlyph(),
											h("input", {
												"data-testid": "session-search-input",
												role: "combobox",
												type: "text",
												value: props.query,
												onInput: (event: Event) => emit("query-change", (event.target as HTMLInputElement).value),
												onKeydown: handleKeyDown,
												placeholder: strings.value.searchPlaceholder,
												"aria-label": strings.value.searchPlaceholder,
												"aria-expanded": "true",
												"aria-autocomplete": "list",
												"aria-controls": listId,
												"aria-activedescendant": activeId.value,
												class:
													"h-full min-w-0 flex-1 border-none bg-transparent text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] outline-none placeholder:text-[var(--kit-fg-muted)]",
											}),
										],
									),
									h("div", { class: "flex min-h-0 flex-1 flex-col gap-2" }, [
										h("div", { class: "flex h-7 shrink-0 items-center justify-between gap-2 px-3" }, [
											h(
												"span",
												{ class: "text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium" },
												strings.value.allTasks,
											),
											h("span", { class: "flex items-center gap-2" }, [
												h("kbd", { class: KBD_CLASS }, [chevronGlyph("m18 15-6-6-6 6")]),
												h("kbd", { class: KBD_CLASS }, [chevronGlyph("m6 9 6 6 6-6")]),
												h("span", { class: `hidden sm:inline ${HINT_CLASS}` }, strings.value.selectHint),
												h("kbd", { class: KBD_CLASS }, "Enter"),
												h("span", { class: `hidden sm:inline ${HINT_CLASS}` }, strings.value.openHint),
												h("span", { class: HINT_CLASS }, format(strings.value.count, { count: props.items.length })),
											]),
										]),
										h("div", { class: `relative flex flex-1 flex-col ${searching.value ? "min-h-12" : "min-h-0"}` }, [
											h(
												"div",
												{
													id: listId,
													role: "listbox",
													"aria-busy": searching.value || props.loadingMore,
													"aria-label": strings.value.listAria,
													"data-testid": "session-search-list",
													class: "min-h-0 flex-1 overflow-y-auto overscroll-contain",
												},
												[...rows(), ...renderNotices()],
											),
											searching.value
												? h(
														"div",
														{
															role: "status",
															"data-testid": "session-search-loading",
															class:
																"pointer-events-none absolute inset-0 grid place-items-center rounded-[var(--kit-radius-sm)] bg-[color-mix(in_srgb,var(--kit-surface)_70%,transparent)]",
														},
														[
															h(ProcessSpinner, { className: "size-5 text-[var(--kit-fg-muted)]" }),
															h("span", { class: "sr-only" }, strings.value.loading),
														],
													)
												: null,
										]),
									]),
								],
							),
						],
					),
				]),
			]);
		};
	},
});
