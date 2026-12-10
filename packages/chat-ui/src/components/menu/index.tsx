import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { type ComponentProps, forwardRef, type ReactNode } from "react";
import { useKitPortalContainer } from "../kit-portal/index.tsx";

/** 命令菜单（Radix DropdownMenu 薄包装）：`Menu`/`MenuTrigger` 原样透传 Radix 能力
 * （方向键导航、Escape 关闭、焦点圈、`asChild`），`MenuContent` 定型弹层
 * （surface 底 + 边框 + `--kit-shadow` + `--kit-animate-overlay-in` 入场 + 条目间 2px），宽度贴
 * 内容不设下限（短文案菜单不留大片空白；需要定宽的消费方经 className 自传，如 composer 菜单
 * 的 w-80），`MenuItem`
 * 定型行高亮（hover 与键盘高亮走 Radix 的 `data-highlighted`）并支持 `icon`/`description`/`trailing`
 * 四段 anatomy（`description` 缺省时 children 原样铺进水平行，兼容扁平「图标+文案」用法）；`active`
 * 以布尔传入时行升级为 `menuitemcheckbox` 并输出 `data-active`，缺省 trailing
 * 时渲染 accent 选中勾。`MenuLabel` 渲染分组标题，`MenuSeparator` 定型分组线，`MenuSub`/
 * `MenuSubTrigger`/`MenuSubContent` 组出二级菜单（SubTrigger 缺省渲染 chevron-right，trailing 可接管）。
 * 弹层经 Portal 渲染到宿主容器（未配置 Provider 时为 body），位置避让与翻面由 Radix 处理（贴底触发器自动向上翻）。退出动画与
 * Tooltip 同策略不做（入场即可），`prefers-reduced-motion` 下动效 token 自动降级为无动画。 */
export const Menu = DropdownMenu.Root;

export const MenuTrigger = DropdownMenu.Trigger;

export const MenuContent = forwardRef<HTMLDivElement, ComponentProps<typeof DropdownMenu.Content>>(function MenuContent(
	{ className, align = "start", sideOffset = 6, ...props },
	ref,
) {
	const container = useKitPortalContainer();
	return (
		<DropdownMenu.Portal container={container ?? undefined}>
			<DropdownMenu.Content
				ref={ref}
				align={align}
				sideOffset={sideOffset}
				className={`z-[9999] flex flex-col gap-0.5 overflow-hidden rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-1 text-[var(--kit-fg)] shadow-[var(--kit-shadow)] [animation:var(--kit-animate-overlay-in)] ${className ?? ""}`}
				{...props}
			/>
		</DropdownMenu.Portal>
	);
});

export const MenuItem = forwardRef<
	HTMLDivElement,
	ComponentProps<typeof DropdownMenu.Item> & {
		/** 行首图标。 */
		icon?: ReactNode;
		/** 主文案下方的弱化说明。 */
		description?: ReactNode;
		/** 行尾接管区：传入后不再渲染内置选中勾。 */
		trailing?: ReactNode;
		/** 传入即升级为 `menuitemcheckbox`（aria-checked 跟随）；true 渲染 accent 选中勾并输出 data-active。 */
		active?: boolean;
	}
>(function MenuItem({ className, icon, description, trailing, active, children, ...props }, ref) {
	// Radix 在 props 展开前才写默认 role="menuitem"，显式传 undefined 会经 spread 把它抹掉，
	// 因此 active 缺省时完全不设 role 键，交还 Radix 默认。
	return (
		<DropdownMenu.Item
			ref={ref}
			{...(active !== undefined ? { role: "menuitemcheckbox", "aria-checked": active } : {})}
			data-active={active === true ? "" : undefined}
			className={`flex min-h-8 w-full cursor-default select-none items-center gap-2 rounded-[var(--kit-radius-control)] px-3 py-1.5 text-start text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] outline-none transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-[var(--kit-bg-subtle)] ${className ?? ""}`}
			{...props}
		>
			{icon}
			{/* description 缺省时 children 铺进水平行（兼容扁平「图标+文案」用法）：svg 经 preflight 是
				block，包进竖排容器会把图标折到文案上方。 */}
			{description != null ? (
				<span className="flex min-w-0 flex-1 flex-col justify-center">
					<span className="truncate">{children}</span>
					<span className="truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
						{description}
					</span>
				</span>
			) : (
				<span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
			)}
			{trailing != null ? <span className="flex shrink-0 items-center">{trailing}</span> : null}
			{active === true && trailing == null ? (
				<span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center text-[var(--kit-accent)]">
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
						className="size-4"
					>
						<path d="M20 6 9 17l-5-5" />
					</svg>
				</span>
			) : null}
		</DropdownMenu.Item>
	);
});

/** 分组分隔线（Radix Separator 透传）：默认实线，`dashed` 用于轻分组。线通栏到弹层内缘
 * （MenuContent p-1 的 4px），上下留白由本组件持有，与条目间 gap-0.5 组出跨线节奏。 */
export const MenuSeparator = forwardRef<
	HTMLDivElement,
	ComponentProps<typeof DropdownMenu.Separator> & { dashed?: boolean }
>(function MenuSeparator({ className, dashed = false, ...props }, ref) {
	return (
		<DropdownMenu.Separator
			ref={ref}
			className={`my-1 shrink-0 border-[var(--kit-border-subtle)] ${
				dashed ? "border-t border-dashed" : "h-px bg-[var(--kit-border-subtle)]"
			} ${className ?? ""}`}
			{...props}
		/>
	);
});

/** 分组标题：弱化小字，不参与方向键导航（Radix Label 语义）。 */
export const MenuLabel = forwardRef<HTMLDivElement, ComponentProps<typeof DropdownMenu.Label>>(function MenuLabel(
	{ className, ...props },
	ref,
) {
	return (
		<DropdownMenu.Label
			ref={ref}
			className={`px-3 py-1.5 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] ${className ?? ""}`}
			{...props}
		/>
	);
});

/** 二级菜单根：透传 Radix Sub 能力（定时开合、方向键进入）。 */
export const MenuSub = DropdownMenu.Sub;

export const MenuSubTrigger = forwardRef<
	HTMLDivElement,
	ComponentProps<typeof DropdownMenu.SubTrigger> & {
		/** 行首图标。 */
		icon?: ReactNode;
		/** 主文案下方的弱化说明。 */
		description?: ReactNode;
		/** 行尾接管区：传入后不再渲染内置 chevron。 */
		trailing?: ReactNode;
	}
>(function MenuSubTrigger({ className, icon, description, trailing, children, ...props }, ref) {
	return (
		<DropdownMenu.SubTrigger
			ref={ref}
			className={`flex min-h-8 w-full cursor-default select-none items-center gap-2 rounded-[var(--kit-radius-control)] px-3 py-1.5 text-start text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] outline-none transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[state=open]:bg-[var(--kit-bg-subtle)] data-[highlighted]:bg-[var(--kit-bg-subtle)] ${className ?? ""}`}
			{...props}
		>
			{icon}
			{description != null ? (
				<span className="flex min-w-0 flex-1 flex-col justify-center">
					<span className="truncate">{children}</span>
					<span className="truncate text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
						{description}
					</span>
				</span>
			) : (
				<span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
			)}
			{trailing != null ? (
				<span className="flex shrink-0 items-center">{trailing}</span>
			) : (
				<span
					aria-hidden="true"
					className="flex size-4 shrink-0 items-center justify-center text-[var(--kit-fg-muted)]"
				>
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
						className="size-4"
					>
						<path d="m9 18 6-6-6-6" />
					</svg>
				</span>
			)}
		</DropdownMenu.SubTrigger>
	);
});

/** 二级弹层：定型与 `MenuContent` 一致，宽度由业务以 className 传入。 */
export const MenuSubContent = forwardRef<HTMLDivElement, ComponentProps<typeof DropdownMenu.SubContent>>(
	function MenuSubContent({ className, align = "start", sideOffset = 6, ...props }, ref) {
		const container = useKitPortalContainer();
		return (
			<DropdownMenu.Portal container={container ?? undefined}>
				<DropdownMenu.SubContent
					ref={ref}
					align={align}
					sideOffset={sideOffset}
					className={`z-[9999] flex flex-col gap-0.5 overflow-hidden rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-1 text-[var(--kit-fg)] shadow-[var(--kit-shadow)] [animation:var(--kit-animate-overlay-in)] ${className ?? ""}`}
					{...props}
				/>
			</DropdownMenu.Portal>
		);
	},
);
