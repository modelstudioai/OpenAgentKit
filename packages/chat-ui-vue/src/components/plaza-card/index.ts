import type { PlazaEntry } from "@openagentkit/sdk/protocol";
import { computed, defineComponent, h, type PropType, type VNode } from "vue";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import plazaCardStrings, { type PlazaCardStrings } from "./strings.ts";

export { type PlazaCardStrings, plazaCardStrings };

export function isIconImageSource(icon: string | undefined): boolean {
	return Boolean(icon && /^(https?:|data:|\/|\.\/)/.test(icon));
}

/**
 * 分类图标（160×160 PNG）：与 React 版同一份映射，卡片图标随分类稳定变化。
 * 分类枚举以 PlazaCategory 为准，新增分类需同时补这张表。
 */
const CATEGORY_ICON_SOURCES: Record<PlazaEntry["category"], string> = {
	general: "https://img.alicdn.com/imgextra/i1/O1CN01Gs21t41Eg5f2h8Qwm_!!6000000000380-2-tps-160-160.png",
	writing: "https://img.alicdn.com/imgextra/i3/O1CN01QeAYP51siSL0GdDXA_!!6000000005800-2-tps-160-160.png",
	coding: "https://img.alicdn.com/imgextra/i4/O1CN01hXB44V2AFICa2zf9M_!!6000000008173-2-tps-160-160.png",
	data: "https://img.alicdn.com/imgextra/i2/O1CN01nbGBPCTKoVB0K8mW_!!6000000001809-2-tps-160-160.png",
	other: "https://img.alicdn.com/imgextra/i2/O1CN01qAYn5Q1lYeYAP6R5M_!!6000000004831-2-tps-160-160.png",
};

function MiniIcon(children: VNode[], className: string) {
	return h(
		"svg",
		{
			"aria-hidden": "true",
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			class: className,
		},
		children,
	);
}

/** 调用次数展示：千位以上按 k 缩写，与广场列表口径一致。 */
function formatCallCount(count: number): string {
	return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}

/** last_used_at → 「今天 / 昨天 / N 天前使用过」；按本地日历日差计算。 */
export function relativeUsedLabel(iso: string, strings: PlazaCardStrings, now = new Date()): string {
	const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
	const days = Math.round((startOf(now) - startOf(new Date(iso))) / 86_400_000);
	if (days <= 0) return strings.usedToday;
	if (days === 1) return strings.usedYesterday;
	return format(strings.usedDaysAgo, { days });
}

/**
 * 广场 Agent 卡片：左图标与右侧内容列顶部对齐，内容列自上而下是名称行、描述、底部行（类型 + 近 30 天调用次数），
 * 底部行在内容列内，左边缘天然与描述/名称对齐。
 * 整卡可点击，Enter / Space 同样触发打开，键盘焦点环落在卡片本身。
 */
export const PlazaCard = defineComponent({
	name: "PlazaCard",
	props: {
		entry: { type: Object as () => PlazaEntry, required: true },
		onOpen: { type: Function as PropType<(slug: string) => void>, required: true },
		strings: { type: Object as () => Partial<PlazaCardStrings>, default: undefined },
	},
	setup(props) {
		const strings = computed(() => resolveStrings(plazaCardStrings, useKitLocale(), props.strings));
		return () => {
			const entry = props.entry;
			const description = entry.description ?? entry.opening_remarks;
			// 分类图标优先；分类映射缺失时才回退到条目自带 icon 或占位 emoji。
			const iconSource = CATEGORY_ICON_SOURCES[entry.category] ?? entry.icon;
			const callCount = formatCallCount(entry.stats.turns_30d);
			const callCountLabel = format(strings.value.turns30dTooltip, { count: callCount });
			return h(
				"div",
				{
					role: "button",
					tabindex: 0,
					"aria-label": `${entry.display_name}，${strings.value.start}`,
					onClick: () => props.onOpen(entry.slug),
					onKeydown: (event: KeyboardEvent) => {
						if (event.key !== "Enter" && event.key !== " ") return;
						event.preventDefault();
						props.onOpen(entry.slug);
					},
					class:
						"flex h-full min-w-0 cursor-pointer flex-col rounded-[var(--kit-radius)] bg-[var(--kit-surface)] p-2 hover:bg-[var(--kit-fg)]/2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-safe:transition-colors",
				},
				[
					h("div", { class: "flex min-w-0 items-start gap-3" }, [
						h(
							"div",
							{
								"aria-hidden": "true",
								class:
									"grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-[var(--kit-radius-icon)] bg-[linear-gradient(135deg,var(--kit-user-bubble),var(--kit-stat-tint))] text-[length:var(--kit-text-prose-title)]",
							},
							[
								isIconImageSource(iconSource)
									? h("img", {
											src: iconSource,
											alt: "",
											loading: "lazy",
											decoding: "async",
											class: "h-8 w-8 object-contain",
										})
									: (iconSource ?? "🤖"),
							],
						),
						// 名称行 22 + 间距 4 + 描述 20 + 间距 4 + 底部行 22 = 72，加 p-2 后整卡 88px，与 infra MCP 广场卡片同一高。
						h("div", { class: "flex min-w-0 flex-1 flex-col gap-1" }, [
							h("div", { class: "flex min-w-0 items-center gap-1.5" }, [
								h(
									"h3",
									{
										class: "min-w-0 flex-1 truncate text-[length:var(--kit-text-heading)] leading-[22px] font-semibold",
										title: entry.display_name,
									},
									entry.display_name,
								),
								entry.featured
									? h(
											"span",
											{
												class:
													"shrink-0 rounded-full bg-[var(--kit-warning)]/15 px-2 py-0.5 text-[length:var(--kit-text-meta)] font-medium text-[var(--kit-warning)]",
											},
											strings.value.featured,
										)
									: null,
								entry.stats.mine
									? h(
											"span",
											{
												class:
													"shrink-0 rounded-full bg-[var(--kit-success)]/15 px-2 py-0.5 text-[length:var(--kit-text-meta)] text-[var(--kit-success)]",
											},
											strings.value.mine,
										)
									: null,
							]),
							h(
								"p",
								{
									class: `truncate text-[length:var(--kit-text-label)] leading-5 text-[var(--kit-fg-muted)] ${description ? "" : "opacity-65"}`,
									title: description ?? undefined,
								},
								description ?? strings.value.noDescription,
							),
							// 底部行是内容列最后一行：左边缘天然与描述/标题对齐，间距走 gap-1（4px）；调用次数仍贴卡片右侧。
							h("div", { class: "flex min-w-0 items-center justify-between gap-2" }, [
								h(
									"span",
									{
										class:
											"shrink-0 rounded-full bg-[var(--kit-bg-subtle)] px-2 py-0.5 text-[length:var(--kit-text-meta)] text-[var(--kit-fg-muted)]",
									},
									strings.value.categories[entry.category],
								),
								h(
									"span",
									{
										class:
											"flex shrink-0 items-center gap-1 text-[length:var(--kit-text-meta)] text-[var(--kit-fg-muted)]",
										title: callCountLabel,
									},
									[
										MiniIcon(
											[h("path", { d: "M22 7 13.5 15.5 8.5 10.5 2 17" }), h("path", { d: "M16 7h6v6" })],
											"h-3 w-3 shrink-0",
										),
										callCount,
									],
								),
							]),
						]),
					]),
				],
			);
		};
	},
});
