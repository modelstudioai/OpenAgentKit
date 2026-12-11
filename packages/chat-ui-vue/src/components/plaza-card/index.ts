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

/**
 * 精选大卡背景图（1110×486 装饰图，与 infra MCP 广场同一批素材）：
 * 调用方按行内位置传 `coverIndex`，一行四张时四张图全部用上。
 */
const FEATURE_COVER_SOURCES = [
	"https://img.alicdn.com/imgextra/i1/O1CN01c4rEZr1q6mWguuWOf_!!6000000005447-2-tps-1110-486.png",
	"https://img.alicdn.com/imgextra/i3/O1CN019mMezR1uOQFDihlXj_!!6000000006027-2-tps-1110-486.png",
	"https://img.alicdn.com/imgextra/i3/O1CN01jFHCY61g76eKBNs8e_!!6000000004094-2-tps-1110-489.png",
	"https://img.alicdn.com/imgextra/i4/O1CN01yEUq841Ti7ef7BxCZ_!!6000000002415-2-tps-1110-489.png",
] as const;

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

/** 行动语义：只读权限的 Agent 是「查看」，其余都是「开始体验」。 */
function openLabel(entry: PlazaEntry, strings: PlazaCardStrings): string {
	return entry.permission === "read" ? strings.view : strings.start;
}

/** last_used_at → 「今天 / 昨天 / N 天前使用过」；按本地日历日差计算。 */
export function relativeUsedLabel(iso: string, strings: PlazaCardStrings, now = new Date()): string {
	const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
	const days = Math.round((startOf(now) - startOf(new Date(iso))) / 86_400_000);
	if (days <= 0) return strings.usedToday;
	if (days === 1) return strings.usedYesterday;
	return format(strings.usedDaysAgo, { days });
}

/** 名称行（含精选/我的徽标）与底部行（类型 + 近 30 天调用次数）两种形态共用。 */
interface CardParts {
	entry: PlazaEntry;
	strings: PlazaCardStrings;
	description: string | undefined;
	callCount: string;
	callCountLabel: string;
}

function nameRowOf({ entry, strings }: CardParts) {
	return h("div", { class: "flex min-w-0 items-center gap-1.5" }, [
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
					strings.featured,
				)
			: null,
		entry.stats.mine
			? h(
					"span",
					{
						class:
							"shrink-0 rounded-full bg-[var(--kit-success)]/15 px-2 py-0.5 text-[length:var(--kit-text-meta)] text-[var(--kit-success)]",
					},
					strings.mine,
				)
			: null,
	]);
}

function metaRowOf({ entry, strings, callCount, callCountLabel }: CardParts) {
	return h("div", { class: "flex min-w-0 items-center justify-between gap-2" }, [
		h(
			"span",
			{
				class:
					"shrink-0 rounded-full bg-[var(--kit-bg-subtle)] px-2 py-0.5 text-[length:var(--kit-text-meta)] text-[var(--kit-fg-muted)]",
			},
			strings.categories[entry.category],
		),
		h(
			"span",
			{
				class: "flex shrink-0 items-center gap-1 text-[length:var(--kit-text-meta)] text-[var(--kit-fg-muted)]",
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
	]);
}

function descriptionOf({ strings, description }: CardParts, className: string) {
	return h(
		"p",
		{ class: `${className} ${description ? "" : "opacity-65"}`, title: description ?? undefined },
		description ?? strings.noDescription,
	);
}

/** 精选大卡：背景图铺满，底部白色信息面板悬浮，渐变压暗图片底部托住面板阴影。 */
function featureCard(parts: CardParts, cover: string, open: () => void, onKeydown: (event: KeyboardEvent) => void) {
	return h(
		"div",
		{
			role: "button",
			tabindex: 0,
			"aria-label": `${parts.entry.display_name}，${openLabel(parts.entry, parts.strings)}`,
			onClick: open,
			onKeydown,
			class:
				"relative flex h-full min-h-64 min-w-0 cursor-pointer flex-col overflow-hidden rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
		},
		[
			// 图片只铺到信息面板上沿（面板再往上压 16px）：卡片底部露出的全是白底，圆角抗锯齿不会带出图片像素。
			h("div", { "aria-hidden": "true", class: "relative min-h-0 flex-1 overflow-hidden" }, [
				h("img", {
					src: cover,
					alt: "",
					loading: "lazy",
					decoding: "async",
					class: "absolute inset-0 h-full w-full object-cover",
				}),
				// 渐变只负责压暗图片底部，让面板的向上阴影在亮色图上也立得住（色值取主题 overlay token）。
				h("div", {
					class: "absolute inset-0 bg-[linear-gradient(180deg,transparent_0%,var(--kit-overlay)_100%)]",
				}),
			]),
			h(
				"div",
				{
					class:
						"relative -mt-4 flex min-w-0 flex-col gap-2 rounded-[var(--kit-radius)] bg-[var(--kit-surface)] px-5 py-3 shadow-[var(--kit-shadow-float)]",
				},
				[
					nameRowOf(parts),
					h("div", { class: "flex min-w-0 flex-col gap-3" }, [
						descriptionOf(
							parts,
							"line-clamp-2 text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]",
						),
						metaRowOf(parts),
					]),
				],
			),
		],
	);
}

/** 列表卡：左图标 + 右侧内容列，底部行在内容列内，左边缘与描述/标题对齐。 */
function listCard(
	parts: CardParts,
	iconSource: string | undefined,
	open: () => void,
	onKeydown: (event: KeyboardEvent) => void,
) {
	return h(
		"div",
		{
			role: "button",
			tabindex: 0,
			"aria-label": `${parts.entry.display_name}，${openLabel(parts.entry, parts.strings)}`,
			onClick: open,
			onKeydown,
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
					nameRowOf(parts),
					descriptionOf(parts, "truncate text-[length:var(--kit-text-label)] leading-5 text-[var(--kit-fg-muted)]"),
					metaRowOf(parts),
				]),
			]),
		],
	);
}

/**
 * 广场 Agent 卡片，两种形态：
 * - `default`：左图标 + 右侧内容列（名称行、描述、底部行），底部行左边缘与描述对齐；
 * - `feature`：精选大卡，背景图铺满、底部白色信息面板悬浮（对齐 infra MCP 广场的精选卡）。
 * 整卡可点击，Enter / Space 同样触发打开，键盘焦点环落在卡片本身。
 */
export const PlazaCard = defineComponent({
	name: "PlazaCard",
	props: {
		entry: { type: Object as () => PlazaEntry, required: true },
		onOpen: { type: Function as PropType<(slug: string) => void>, required: true },
		strings: { type: Object as () => Partial<PlazaCardStrings>, default: undefined },
		/** 卡片形态：`feature` 为精选大卡（带背景图），缺省为列表卡。 */
		variant: { type: String as PropType<"default" | "feature">, default: "default" },
		/** 精选大卡背景图序号，按 4 张图循环取模；缺省 0。 */
		coverIndex: { type: Number, default: 0 },
	},
	setup(props) {
		const strings = computed(() => resolveStrings(plazaCardStrings, useKitLocale(), props.strings));
		return () => {
			const entry = props.entry;
			const callCount = formatCallCount(entry.stats.turns_30d);
			const parts: CardParts = {
				entry,
				strings: strings.value,
				description: entry.description ?? entry.opening_remarks,
				callCount,
				callCountLabel: format(strings.value.turns30dTooltip, { count: callCount }),
			};
			const open = () => props.onOpen(entry.slug);
			const onKeydown = (event: KeyboardEvent) => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				props.onOpen(entry.slug);
			};
			if (props.variant === "feature") {
				const cover =
					FEATURE_COVER_SOURCES[props.coverIndex % FEATURE_COVER_SOURCES.length] ?? FEATURE_COVER_SOURCES[0];
				return featureCard(parts, cover, open, onKeydown);
			}
			// 分类图标优先；分类映射缺失时才回退到条目自带 icon 或占位 emoji。
			return listCard(parts, CATEGORY_ICON_SOURCES[entry.category] ?? entry.icon, open, onKeydown);
		};
	},
});
