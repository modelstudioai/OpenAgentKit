import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { type ComponentProps, forwardRef, type ReactNode } from "react";
import { useKitPortalContainer } from "../kit-portal/index.tsx";
import { MenuItem, MenuSubTrigger } from "../menu/index.tsx";

/** 级联选择器（设计稿 88-11567「会话操作菜单 · 百炼」）：行尾操作菜单的定型壳，条目基座与 Menu
 * 族共享。`CascadeMenu`/`CascadeMenuTrigger`/`CascadeMenuSub`/`CascadeMenuSubTrigger` 透传 Radix
 * 与 Menu 同名能力（SubTrigger 缺省渲染 chevron-right）；`CascadeMenuContent` 与
 * `CascadeMenuSubContent` 定型级联弹层：224 宽由调用方以 className 固定（如 `w-56`），16px 圆角与
 * `0 6px 10px` 5% 阴影取设计稿规格（kit token 无对应档位），内边距 4、条目间 2、描边
 * `--kit-border`；一级与二级的 `align`/`sideOffset`/`alignOffset` 都是 props，弹层挂侧栏右侧
 * 这类偏移由调用方配置。`CascadeMenuItem` 在 MenuItem 基座（32 高、13/20 文案、12px 圆角、
 * 8px 图文距）上加 `danger` 危险色，图标由调用方按设计稿 16px 传入；`CascadeMenuSeparator`
 * 定型危险区前的虚线分组线（`--kit-border`，上下 4、左右 12 缩进；2026-11-30 拍板）。弹层经 Portal
 * 渲染到宿主容器（未配置 Provider 时为 body），位置避让与翻面由 Radix 处理，入场动效与 reduced-motion 降级沿用主题 token。 */
export const CascadeMenu = DropdownMenu.Root;

export const CascadeMenuTrigger = DropdownMenu.Trigger;

const CASCADE_PANEL_CLASS =
	"z-[9999] flex flex-col gap-0.5 overflow-hidden rounded-2xl border border-[var(--kit-border)] bg-[var(--kit-surface)] p-1 text-[var(--kit-fg)] shadow-[0_6px_10px_#0000000d] [animation:var(--kit-animate-overlay-in)]";

export const CascadeMenuContent = forwardRef<HTMLDivElement, ComponentProps<typeof DropdownMenu.Content>>(
	function CascadeMenuContent({ className, align = "start", sideOffset = 6, ...props }, ref) {
		const container = useKitPortalContainer();
		return (
			<DropdownMenu.Portal container={container ?? undefined}>
				<DropdownMenu.Content
					ref={ref}
					align={align}
					sideOffset={sideOffset}
					className={`${CASCADE_PANEL_CLASS} ${className ?? ""}`}
					{...props}
				/>
			</DropdownMenu.Portal>
		);
	},
);

export const CascadeMenuItem = forwardRef<
	HTMLDivElement,
	ComponentProps<typeof DropdownMenu.Item> & {
		/** 行首图标：调用方按设计稿 16px 传入（如 `size-4` 的 svg），色随行内 currentColor。 */
		icon?: ReactNode;
		/** 危险动作（永久删除等）：文案与图标转 `--kit-danger` 色。 */
		danger?: boolean;
	}
>(function CascadeMenuItem({ className, icon, danger = false, ...props }, ref) {
	return (
		<MenuItem
			ref={ref}
			icon={icon}
			className={danger ? `text-[var(--kit-danger)] ${className ?? ""}` : className}
			{...props}
		/>
	);
});

/** 危险区分隔线（设计稿 88-11567「分隔线 · 危险操作」）：虚线 `--kit-border`（2026-11-30 用户
 * 拍板菜单列表分隔线一律虚线，替代早前按 DSL 字面做的实线），与 MenuSeparator 的
 * border-subtle 轻分组线不同档。 */
export const CascadeMenuSeparator = forwardRef<HTMLDivElement, ComponentProps<typeof DropdownMenu.Separator>>(
	function CascadeMenuSeparator({ className, ...props }, ref) {
		return (
			<DropdownMenu.Separator
				ref={ref}
				className={`mx-3 my-1 shrink-0 border-t border-dashed border-[var(--kit-border)] ${className ?? ""}`}
				{...props}
			/>
		);
	},
);

/** 二级级联：透传 Radix Sub 能力（悬停/方向键开合），二级弹层经 Portal 挂宿主容器（未配置 Provider 时为 body）。 */
export const CascadeMenuSub = DropdownMenu.Sub;

export const CascadeMenuSubTrigger = MenuSubTrigger;

export const CascadeMenuSubContent = forwardRef<HTMLDivElement, ComponentProps<typeof DropdownMenu.SubContent>>(
	function CascadeMenuSubContent({ className, align = "start", sideOffset = 6, ...props }, ref) {
		const container = useKitPortalContainer();
		return (
			<DropdownMenu.Portal container={container ?? undefined}>
				<DropdownMenu.SubContent
					ref={ref}
					align={align}
					sideOffset={sideOffset}
					className={`${CASCADE_PANEL_CLASS} ${className ?? ""}`}
					{...props}
				/>
			</DropdownMenu.Portal>
		);
	},
);
