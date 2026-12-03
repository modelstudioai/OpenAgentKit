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

const CAPABILITY_KEYS: Array<keyof PlazaEntry["capabilities"]> = [
	"streaming",
	"fileUpload",
	"artifacts",
	"threads",
	"reasoning",
];

const CAPABILITY_PATHS: Record<keyof PlazaEntry["capabilities"], string[]> = {
	streaming: ["M13 2 3 14h9l-1 8 10-12h-9l1-8Z"],
	fileUpload: [
		"m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48",
	],
	artifacts: [
		"M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z",
		"m3.3 7 8.7 5 8.7-5",
		"M12 22V12",
	],
	threads: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
	reasoning: [
		"m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z",
	],
};

/** last_used_at → 「今天 / 昨天 / N 天前使用过」；按本地日历日差计算。 */
export function relativeUsedLabel(iso: string, strings: PlazaCardStrings, now = new Date()): string {
	const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
	const days = Math.round((startOf(now) - startOf(new Date(iso))) / 86_400_000);
	if (days <= 0) return strings.usedToday;
	if (days === 1) return strings.usedYesterday;
	return format(strings.usedDaysAgo, { days });
}

/**
 * 广场 Agent 卡片：左图标与右侧「名称 / 描述」顶部对齐成一行，能力行再左对齐图标铺满一行。
 * 整卡点击即开始体验；「开始体验」按钮悬停/聚焦时从底部浮层出现，会盖住底部的能力行。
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
			const capabilities = CAPABILITY_KEYS.filter((key) => entry.capabilities[key]);
			// 能力行单行截断；悬停时用原生 tooltip 展示完整清单。
			const capabilitySummary = capabilities.map((key) => strings.value.capabilities[key]).join(" · ");
			return h(
				"div",
				{
					// 整卡的语义由内层「开始体验」按钮承载，键盘 click 冒泡到卡片后统一打开。
					onClick: () => props.onOpen(entry.slug),
					class:
						"group relative flex h-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-[var(--kit-radius)] bg-[var(--kit-surface)] p-4 pb-[22px] hover:bg-[var(--kit-fg)]/2 motion-safe:transition-colors sm:p-5 sm:pb-[26px]",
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
						// 名称行 24 + 间距 4 + 描述 20 = 图标高度 48：标题对齐图标顶部、描述对齐底部。
						h("div", { class: "flex min-w-0 flex-1 flex-col gap-1" }, [
							h("div", { class: "flex min-h-6 min-w-0 items-center gap-1.5" }, [
								h(
									"h3",
									{
										class: "min-w-0 flex-1 truncate text-[length:var(--kit-text-heading)] leading-6 font-semibold",
										title: entry.display_name,
									},
									entry.display_name,
								),
								h(
									"span",
									{
										class:
											"shrink-0 rounded-full bg-[var(--kit-bg-subtle)] px-2 py-0.5 text-[length:var(--kit-text-meta)] text-[var(--kit-fg-muted)]",
									},
									strings.value.categories[entry.category],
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
						]),
					]),
					h(
						"div",
						{
							class:
								"mt-2 flex min-w-0 items-center gap-x-1 overflow-hidden text-[length:var(--kit-text-meta)] whitespace-nowrap text-[var(--kit-fg-muted)]",
							title: capabilitySummary || undefined,
						},
						capabilities.map((key) =>
							h("span", { key, class: "flex shrink-0 items-center gap-0.5" }, [
								MiniIcon(
									CAPABILITY_PATHS[key].map((d) => h("path", { key: d, d })),
									"h-3 w-3 shrink-0 text-[var(--kit-accent)]",
								),
								strings.value.capabilities[key],
							]),
						),
					),
					h(
						"div",
						{
							class:
								"pointer-events-none absolute inset-x-0 bottom-0 flex bg-[linear-gradient(to_top,color-mix(in_oklab,var(--kit-fg)_2%,var(--kit-surface))_55%,transparent)] p-2.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 motion-safe:transition-opacity",
						},
						[
							h(
								"button",
								{
									type: "button",
									class:
										"pointer-events-auto flex min-h-8 w-full items-center justify-center gap-1 rounded-full bg-[var(--kit-accent)] px-3 py-1.5 text-[length:var(--kit-text-meta)] font-medium text-[var(--kit-accent-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-safe:active:scale-95",
								},
								[
									strings.value.start,
									MiniIcon([h("path", { d: "M5 12h14" }), h("path", { d: "m12 5 7 7-7 7" })], "h-3 w-3"),
								],
							),
						],
					),
				],
			);
		};
	},
});
