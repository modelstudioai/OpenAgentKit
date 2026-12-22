import type { CSSProperties } from "react";
import { SidebarCollapseIcon, SidebarExpandIcon } from "../icons/index.tsx";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import sidebarCollapseHandleStrings, { type SidebarCollapseHandleStrings } from "./strings.ts";

/** 侧栏右缘折叠把手（对齐 bailian-web 左菜单 Sidebar collapseHandle）：
 * 13×42 圆角胶囊常驻灰色（#F2F2F4），hover 换白底 + 大扩散阴影，
 * 背景/前景/阴影各 0.15s 过渡；图标用设计稿「收起侧栏」/「展开侧栏」（32 盒/
 * 内置 60% 墨色），收起态切换为 SidebarExpandIcon。
 * 定位：absolute right-0 垂直居中、translateX(50%) 压边——需放在与侧栏同宽且
 * position: relative 的容器内（容器宽度过渡时把手随边缘移动）。 */
export interface SidebarCollapseHandleProps {
	/** 当前是否已收起：决定箭头方向与 aria-label/title 文案。 */
	collapsed: boolean;
	onToggle(): void;
	/** 移动端隐藏（默认 true）：移动端侧栏走抽屉，没有桌面折叠入口。 */
	hideOnMobile?: boolean;
	/** 覆盖内置文案（折叠/展开两态），接入方 i18n 自行注入。 */
	strings?: Partial<SidebarCollapseHandleStrings>;
	className?: string;
	style?: CSSProperties;
	"data-testid"?: string;
}

export function SidebarCollapseHandle({
	collapsed,
	onToggle,
	hideOnMobile = true,
	strings: stringsOverride,
	className,
	style,
	"data-testid": dataTestId,
}: SidebarCollapseHandleProps) {
	const strings = resolveStrings(sidebarCollapseHandleStrings, useKitLocale(), stringsOverride);
	const label = collapsed ? strings.expand : strings.collapse;
	return (
		<button
			type="button"
			data-testid={dataTestId}
			aria-label={label}
			title={label}
			aria-expanded={!collapsed}
			onClick={onToggle}
			style={{ color: "#14151C", ...style }}
			className={[
				"absolute top-1/2 right-0 z-10 h-[42px] w-[13px] -translate-y-1/2 translate-x-1/2 cursor-pointer place-items-center",
				"rounded-full border-0 bg-[#F2F2F4] p-0",
				"transition-[background-color,color,box-shadow] duration-150 ease-[ease]",
				"hover:bg-white hover:shadow-[0_9px_28px_8px_rgb(0_0_0/0.05),0_3px_6px_-4px_rgb(0_0_0/0.12),0_6px_16px_rgb(0_0_0/0.08)]",
				"after:absolute after:inset-y-0 after:-left-2 after:-right-2 after:content-['']",
				"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
				"motion-reduce:transition-none",
				hideOnMobile ? "hidden md:grid" : "grid",
				className ?? "",
			].join(" ")}
		>
			<span className="flex h-3 w-3 shrink-0 items-center justify-center">
				{/* 32 盒图标在 12px 槽内居中溢出显示：必须 shrink-0，否则会被 flex 压到 12px 缩成一点 */}
				{collapsed ? (
					<SidebarExpandIcon size={32} className="shrink-0" />
				) : (
					<SidebarCollapseIcon size={32} className="shrink-0" />
				)}
			</span>
		</button>
	);
}
