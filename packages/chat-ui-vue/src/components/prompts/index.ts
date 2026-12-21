import { computed, defineComponent, h, type PropType, ref, type VNode, watch } from "vue";
import { useKitStrings } from "../kit-i18n/index.ts";
import promptsStrings from "./strings.ts";

export interface PromptsItemBase {
	key: string;
	icon?: VNode;
	label?: VNode | string;
	description?: VNode | string;
	disabled?: boolean;
}

export interface PromptsItem extends PromptsItemBase {
	children?: PromptsItemBase[];
}

export type PromptsSemantic = "root" | "title" | "list" | "item" | "itemContent" | "subList" | "subItem";

const ITEM =
	"flex min-h-10 min-w-0 max-w-full flex-none items-start gap-3 rounded-[var(--kit-radius)] text-left text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg)] [overflow-wrap:anywhere]";
const CARD = "border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] px-4 py-3";
const INTERACTIVE =
	"cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed";
const SUB_ITEM = "bg-[var(--kit-bg-subtle)] px-3 py-2 transition-colors enabled:hover:bg-[var(--kit-nav-active)]";
// 翻页钮：32×32 透明圆热区浮在渐隐端，设计稿（133-22008）无边框无底色无阴影，仅细线 chevron
const NAV_BUTTON =
	"absolute top-1/2 z-10 grid size-8 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
// 渐隐带宽度 60px 对齐设计稿 ::after 白块；用 mask 而非色块叠加，不依赖宿主背景色
const FADE_BOTH =
	"[mask-image:linear-gradient(to_right,transparent_0,black_60px,black_calc(100%-60px),transparent_100%)]";
const FADE_PREVIOUS = "[mask-image:linear-gradient(to_right,transparent_0,black_60px)]";
const FADE_MORE = "[mask-image:linear-gradient(to_right,black_calc(100%-60px),transparent_100%)]";

function cx(...names: Array<string | false | undefined>): string {
	return names.filter(Boolean).join(" ");
}

function itemBody(item: PromptsItemBase, contentClassName?: string, children: (VNode | null)[] = []): (VNode | null)[] {
	return [
		item.icon ? h("span", { "aria-hidden": "true", class: "flex h-5 shrink-0 items-center" }, [item.icon]) : null,
		h("span", { class: cx("flex min-w-0 flex-1 flex-col gap-1", contentClassName) }, [
			item.label ? h("span", { class: "font-medium leading-6" }, [item.label]) : null,
			item.description
				? h("span", { class: "text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]" }, [
						item.description,
					])
				: null,
			...children,
		]),
	];
}

function chevron(direction: "left" | "right"): VNode {
	return h(
		"svg",
		{
			"aria-hidden": "true",
			viewBox: "0 0 12 12",
			width: "12",
			height: "12",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "0.82",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
		},
		[h("path", { d: direction === "left" ? "m7 3-3 3 3 3" : "m5 3 3 3-3 3" })],
	);
}

function navButton(direction: "left" | "right", label: string, onClick: () => void): VNode {
	return h(
		"button",
		{
			type: "button",
			"aria-label": label,
			class: cx(NAV_BUTTON, direction === "left" ? "left-0" : "right-0"),
			onClick,
		},
		[chevron(direction)],
	);
}

/** 渐隐三态跟随两侧翻页钮的可用性：mask 而非色块叠加，不依赖宿主背景色 */
function fadeMaskClass(canScrollPrevious: boolean, canScrollMore: boolean): string {
	return canScrollPrevious ? (canScrollMore ? FADE_BOTH : FADE_PREVIOUS) : canScrollMore ? FADE_MORE : "";
}

/** 提示集：开场引导里的示例问题/快捷入口。数据来自调用方，点击只回调，不直接发送。
 * 横滚档（非 vertical/wrap）内容溢出时两端渐隐并出现翻页钮，点击按页宽滚动。 */
export const Prompts = defineComponent({
	name: "Prompts",
	props: {
		items: { type: Array as () => PromptsItem[], default: () => [] },
		title: { type: [String, Object] as PropType<VNode | string>, default: undefined },
		onItemClick: { type: Function as PropType<(info: { data: PromptsItem }) => void>, default: undefined },
		vertical: { type: Boolean, default: false },
		wrap: { type: Boolean, default: false },
		className: { type: String, default: "" },
		classNames: { type: Object as () => Partial<Record<PromptsSemantic, string>>, default: () => ({}) },
	},
	setup(props) {
		const strings = useKitStrings(promptsStrings);
		const scrollEl = ref<HTMLElement | null>(null);
		const canScrollPrevious = ref(false);
		const canScrollMore = ref(false);
		const horizontal = computed(() => !props.vertical && !props.wrap);

		const update = () => {
			const el = scrollEl.value;
			if (!el) return;
			canScrollPrevious.value = el.scrollLeft > 0;
			canScrollMore.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
		};

		const scrollByPage = (direction: -1 | 1) => {
			const el = scrollEl.value;
			if (!el) return;
			const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			el.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: reduce ? "auto" : "smooth" });
		};

		watch(
			() => [horizontal.value, scrollEl.value] as const,
			([isHorizontal, el], _previous, onCleanup) => {
				if (!isHorizontal || !el) return;
				update();
				const observer = new ResizeObserver(update);
				observer.observe(el);
				el.addEventListener("scroll", update, { passive: true });
				onCleanup(() => {
					observer.disconnect();
					el.removeEventListener("scroll", update);
				});
			},
			{ flush: "post" },
		);

		return () => {
			if (props.items.length === 0) return null;
			const names = props.classNames;
			const renderItem = (item: PromptsItem) => {
				if (item.children?.length)
					return h(
						"div",
						{
							key: item.key,
							class: cx(
								ITEM,
								CARD,
								props.wrap && !props.vertical && "max-sm:w-full",
								"transition-colors",
								item.disabled && "cursor-not-allowed opacity-50",
								names.item,
							),
						},
						itemBody(item, names.itemContent, [
							h("span", { class: cx("mt-2 flex flex-col gap-1.5", names.subList) }, [
								...item.children.map((child) =>
									h(
										"button",
										{
											key: child.key,
											type: "button",
											disabled: item.disabled || child.disabled,
											onClick: () => props.onItemClick?.({ data: child }),
											class: cx(ITEM, INTERACTIVE, SUB_ITEM, !item.disabled && "disabled:opacity-50", names.subItem),
										},
										itemBody(child),
									),
								),
							]),
						]),
					);
				return h(
					"button",
					{
						key: item.key,
						type: "button",
						disabled: item.disabled,
						onClick: () => props.onItemClick?.({ data: item }),
						class: cx(
							ITEM,
							CARD,
							props.wrap && !props.vertical && "max-sm:w-full",
							INTERACTIVE,
							"disabled:opacity-50",
							"transition-colors",
							"enabled:hover:border-[var(--kit-border)] enabled:hover:bg-[var(--kit-bg-subtle)]",
							names.item,
						),
					},
					itemBody(item, names.itemContent),
				);
			};
			const list = props.items.map(renderItem);
			// 横滚条带：溢出时两端渐隐，翻页钮浮在两端按页宽滚动
			const scrollerBand = (): VNode =>
				h("div", { class: "relative min-w-0" }, [
					h(
						"div",
						{
							ref: scrollEl,
							class: cx(
								"flex min-w-0 gap-3 overflow-x-auto",
								fadeMaskClass(canScrollPrevious.value, canScrollMore.value),
								names.list,
							),
						},
						list,
					),
					canScrollPrevious.value ? navButton("left", strings.value.previous, () => scrollByPage(-1)) : null,
					canScrollMore.value ? navButton("right", strings.value.more, () => scrollByPage(1)) : null,
				]);
			return h("div", { class: cx("flex min-w-0 max-w-full flex-col gap-3", props.className, names.root) }, [
				props.title
					? h(
							"div",
							{ class: cx("text-[length:var(--kit-text-base)] font-semibold text-[var(--kit-fg)]", names.title) },
							[props.title],
						)
					: null,
				horizontal.value
					? scrollerBand()
					: h(
							"div",
							{
								class: cx("flex min-w-0 gap-2", props.vertical ? "flex-col items-start" : "flex-wrap", names.list),
							},
							list,
						),
			]);
		};
	},
});
