import {
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuPortal,
	DropdownMenuRoot,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "reka-ui";
import { defineComponent, h, nextTick, type PropType, type VNode } from "vue";
import { useKitPortalContainer } from "../kit-portal/index.ts";

/** 命令菜单（Reka UI DropdownMenu 薄包装）：`Menu`/`MenuTrigger` 原样透传 reka 能力
 * （方向键导航、Escape 关闭、焦点圈、`asChild`），`MenuContent` 定型弹层
 * （surface 底 + 边框 + `--kit-shadow` + `--kit-animate-overlay-in` 入场 + 条目间 2px）并补齐
 * 键盘打开后焦点落首项、Enter 执行首项的兜底；宽度贴内容不设下限（需要定宽经 class 自传，
 * 如 composer 菜单的 w-80）；`MenuItem` 定型行高亮（reka 的 `data-highlighted`）
 * 并支持 icon/description/trailing 同名插槽组出四段 anatomy（description 缺省时 default 插槽
 * 原样铺进水平行，兼容扁平「图标+文案」用法）；`active` 以布尔传入时行升级为
 * `menuitemcheckbox` 并输出 `data-active`，缺省 trailing 插槽时渲染 accent 选中勾。`MenuLabel`
 * 渲染分组标题，`MenuSeparator` 定型分组线（`dashed` 用于轻分组），`MenuSub`/`MenuSubTrigger`/
 * `MenuSubContent` 组出二级菜单（SubTrigger 缺省渲染 chevron-right，trailing 插槽可接管）。
 * 弹层经 Teleport 渲染到宿主容器（未配置 Provider 时为 body），位置避让与翻面由 reka 处理；退出动画与 Tooltip 同策略不做
 * （入场即可），`prefers-reduced-motion` 下动效 token 自动降级为无动画。定型类与 React 版逐字一致。 */
export const Menu = DropdownMenuRoot;
export const MenuTrigger = DropdownMenuTrigger;

const MENU_CONTENT_CLASS =
	"z-[9999] flex flex-col gap-0.5 overflow-hidden rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-1 text-[var(--kit-fg)] shadow-[var(--kit-shadow)] [animation:var(--kit-animate-overlay-in)]";
const MENU_ROW_CLASS =
	"flex min-h-8 w-full cursor-default select-none items-center gap-2 rounded-[var(--kit-radius-control)] px-3 py-1.5 text-start text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] outline-none transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-[var(--kit-bg-subtle)]";
const MENU_ROW_OPEN_CLASS = `${MENU_ROW_CLASS} data-[state=open]:bg-[var(--kit-bg-subtle)]`;
const MENU_BODY_CLASS = "flex min-w-0 flex-1 flex-col justify-center";
// description 缺省时 default 插槽铺进水平行（兼容扁平「图标+文案」用法）：svg 经 preflight 是
// block，包进竖排容器会把图标折到文案上方。
const MENU_FLAT_CLASS = "flex min-w-0 flex-1 items-center gap-2";
const MENU_DESCRIPTION_CLASS = "truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]";

function svgIcon(path: string, tint: string): VNode {
	return h("span", { "aria-hidden": "true", class: `flex size-4 shrink-0 items-center justify-center ${tint}` }, [
		h(
			"svg",
			{
				"aria-hidden": "true",
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				"stroke-width": "2",
				"stroke-linecap": "round",
				"stroke-linejoin": "round",
				class: "size-4",
			},
			[h("path", { d: path })],
		),
	]);
}

// accent 选中勾（lucide check）与二级菜单 chevron-right（lucide），与 React 版同一路径。
const CHECK_ICON = () => svgIcon("M20 6 9 17l-5-5", "text-[var(--kit-accent)]");
const CHEVRON_ICON = () => svgIcon("m9 18 6-6-6-6", "text-[var(--kit-fg-muted)]");

export const MenuContent = defineComponent({
	name: "MenuContent",
	inheritAttrs: false,
	props: {
		align: { type: String as PropType<"start" | "center" | "end">, default: "start" },
		sideOffset: { type: Number, default: 6 },
	},
	setup(props, { attrs, slots }) {
		return () => {
			const { class: className, ...rest } = attrs;
			const container = useKitPortalContainer();
			return h(DropdownMenuPortal, { to: container ?? undefined }, () =>
				h(
					DropdownMenuContent,
					{
						...rest,
						align: props.align,
						sideOffset: props.sideOffset,
						class: `${MENU_CONTENT_CLASS} ${typeof className === "string" ? className : ""}`,
						// 与 Radix 一致：键盘打开后焦点落在首项，Enter 才能直接执行命令。
						// 按 collection item 取首项，menuitemcheckbox 行也能命中。
						onOpenAutoFocus: (event: Event) => {
							const content = event.currentTarget as HTMLElement | null;
							const find = () =>
								content?.querySelector<HTMLElement>("[data-reka-collection-item]") ??
								document.querySelector<HTMLElement>('[role="menu"] [data-reka-collection-item]');
							const first = find();
							if (first) {
								first.focus({ preventScroll: true });
								return;
							}
							let attempts = 0;
							const focusFirst = () => {
								const item = find();
								if (item) {
									item.focus({ preventScroll: true });
									return;
								}
								if (attempts++ < 20) requestAnimationFrame(focusFirst);
							};
							void nextTick(() => requestAnimationFrame(focusFirst));
						},
						// 兜底：焦点若停在菜单容器上，Enter 仍执行首项，而不是被吞掉。
						onKeydown: (event: KeyboardEvent) => {
							if (event.key !== "Enter") return;
							const content = event.currentTarget as HTMLElement | null;
							const active = document.activeElement;
							if (content && active && active !== content && content.contains(active)) return;
							const item = document.querySelector<HTMLElement>('[role="menu"] [data-reka-collection-item]');
							if (!item) return;
							event.preventDefault();
							item.click();
						},
					},
					slots,
				),
			);
		};
	},
});

export const MenuItem = defineComponent({
	name: "MenuItem",
	inheritAttrs: false,
	props: {
		/** 传入即升级为 `menuitemcheckbox`（aria-checked 跟随）；true 渲染 accent 选中勾并输出 data-active。 */
		active: { type: Boolean, default: undefined },
	},
	setup(props, { attrs, slots }) {
		return () => {
			const { class: className, ...rest } = attrs;
			return h(
				DropdownMenuItem,
				{
					...rest,
					// reka 在内部 role="menuitem" 之后合并 $attrs，同键覆盖生效。
					...(props.active !== undefined ? { role: "menuitemcheckbox", "aria-checked": String(props.active) } : {}),
					...(props.active === true ? { "data-active": "" } : {}),
					class: `${MENU_ROW_CLASS} ${typeof className === "string" ? className : ""}`,
				},
				{
					default: () => [
						slots.icon?.(),
						slots.description != null
							? h("span", { class: MENU_BODY_CLASS }, [
									h("span", { class: "truncate" }, slots.default?.() ?? []),
									h("span", { class: MENU_DESCRIPTION_CLASS }, slots.description?.() ?? []),
								])
							: h("span", { class: MENU_FLAT_CLASS }, slots.default?.() ?? []),
						slots.trailing != null
							? h("span", { class: "flex shrink-0 items-center" }, slots.trailing?.() ?? [])
							: null,
						props.active === true && slots.trailing == null ? CHECK_ICON() : null,
					],
				},
			);
		};
	},
});

/** 分组分隔线：默认实线，`dashed` 用于轻分组。线通栏到弹层内缘（弹层 p-1 的 4px），
 * 上下留白由本组件持有，与条目间 gap-0.5 组出跨线节奏。 */
export const MenuSeparator = defineComponent({
	name: "MenuSeparator",
	inheritAttrs: false,
	props: { dashed: { type: Boolean, default: false } },
	setup(props, { attrs, slots }) {
		return () => {
			const { class: className, ...rest } = attrs;
			return h(
				DropdownMenuSeparator,
				{
					...rest,
					class: `my-1 shrink-0 border-[var(--kit-border-subtle)] ${
						props.dashed ? "border-t border-dashed" : "h-px bg-[var(--kit-border-subtle)]"
					} ${typeof className === "string" ? className : ""}`,
				},
				slots,
			);
		};
	},
});

/** 分组标题：弱化小字，不参与方向键导航。 */
export const MenuLabel = defineComponent({
	name: "MenuLabel",
	inheritAttrs: false,
	setup(_props, { attrs, slots }) {
		return () => {
			const { class: className, ...rest } = attrs;
			return h(
				DropdownMenuLabel,
				{
					...rest,
					class: `px-3 py-1.5 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] ${
						typeof className === "string" ? className : ""
					}`,
				},
				slots,
			);
		};
	},
});

/** 二级菜单根：透传 reka Sub 能力（定时开合、方向键进入）。 */
export const MenuSub = DropdownMenuSub;

export const MenuSubTrigger = defineComponent({
	name: "MenuSubTrigger",
	inheritAttrs: false,
	setup(_props, { attrs, slots }) {
		return () => {
			const { class: className, ...rest } = attrs;
			return h(
				DropdownMenuSubTrigger,
				{
					...rest,
					class: `${MENU_ROW_OPEN_CLASS} ${typeof className === "string" ? className : ""}`,
				},
				{
					default: () => [
						slots.icon?.(),
						slots.description != null
							? h("span", { class: MENU_BODY_CLASS }, [
									h("span", { class: "truncate" }, slots.default?.() ?? []),
									h("span", { class: MENU_DESCRIPTION_CLASS }, slots.description?.() ?? []),
								])
							: h("span", { class: MENU_FLAT_CLASS }, slots.default?.() ?? []),
						slots.trailing != null
							? h("span", { class: "flex shrink-0 items-center" }, slots.trailing?.() ?? [])
							: CHEVRON_ICON(),
					],
				},
			);
		};
	},
});

/** 二级弹层：定型与 `MenuContent` 一致，宽度由业务以 class 传入。 */
export const MenuSubContent = defineComponent({
	name: "MenuSubContent",
	inheritAttrs: false,
	props: { sideOffset: { type: Number, default: 6 } },
	setup(props, { attrs, slots }) {
		return () => {
			const { class: className, ...rest } = attrs;
			const container = useKitPortalContainer();
			return h(DropdownMenuPortal, { to: container ?? undefined }, () =>
				h(
					DropdownMenuSubContent,
					{
						...rest,
						sideOffset: props.sideOffset,
						class: `${MENU_CONTENT_CLASS} ${typeof className === "string" ? className : ""}`,
					},
					slots,
				),
			);
		};
	},
});
