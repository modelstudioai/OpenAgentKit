import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";

/**
 * 右侧资源面板（设计稿 68:28061）：卡片内容与分区节奏的统一定义。
 *
 * 卡壳（灰底、描边、圆角、右侧 24 列留白）由 Layout 的 DesktopAside 提供；本组件负责卡内
 * 标题栏与滚动区：标题行 32、标题 16/500/24，滚动区左右 16、上 12、下 16，分区之间 gap 12。
 * 业务侧只组装分区与行，不再自行声明间距。
 */

export interface AsidePanelProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
	/** 面板标题（设计稿 16/500/24）。 */
	title: ReactNode;
	/** 移动端覆盖层的关闭按钮；桌面端常驻开关由 AsideToggle 渲染在内容区，不占标题行。 */
	closeButton?: ReactNode;
	children: ReactNode;
}

/** 面板卡片内容：固定标题行 + 可滚动分区区。 */
export function AsidePanel({ title, closeButton, children, className = "", ...props }: AsidePanelProps) {
	return (
		<aside {...props} className={`flex min-h-0 min-w-0 flex-1 flex-col ${className}`}>
			<div className="flex min-h-14 shrink-0 items-center gap-2 border-b border-[var(--kit-border-subtle)] px-4 md:mt-4 md:min-h-8 md:border-b-0">
				<span className="min-w-0 flex-1 truncate text-[length:var(--kit-text-heading)] leading-6 font-medium text-[var(--kit-fg)]">
					{title}
				</span>
				{closeButton}
			</div>
			<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4 pt-4 md:pt-3">
				{children}
			</div>
		</aside>
	);
}

/** 分区间虚线：设计稿 9px 行内留白（上下各 4）+ 1px 虚线，左右内缩 4。 */
export function AsidePanelDivider() {
	return <div aria-hidden className="mx-1 my-1 shrink-0 border-t border-dashed border-[var(--kit-border)]" />;
}

export interface AsidePanelSectionProps {
	title: ReactNode;
	/** 数量后缀（如「产物 3」）；不传不渲染。 */
	count?: number;
	/** 首个分区传 false，避免顶部多一条虚线。 */
	divider?: boolean;
	/** 标题行可折叠（员工端沿用 details 折叠）；缺省静态标题。 */
	collapsible?: boolean;
	/** 折叠分区默认展开；仅在 collapsible 时生效。 */
	defaultOpen?: boolean;
	/** 可折叠时是否显示展开箭头；需要「只点标题、不出图标」时传 false。 */
	indicator?: boolean;
	/** 正文独立滚动：分区占满面板剩余高度，内容在分区内滚动（如产物列表），面板整体不滚。
	 * 分区压缩时不低于「标题 + 一行」的高度，否则短面板里连一条数据都显示不全。 */
	scrollable?: boolean;
	children?: ReactNode;
	className?: string;
}

/** 资源分区：标题行 14/500/22（左右 8），正文上间距 8、行间距 2，分区上下 12/8。 */
export function AsidePanelSection({
	title,
	count,
	divider = true,
	collapsible = false,
	defaultOpen = true,
	indicator = true,
	scrollable = false,
	children,
	className = "",
}: AsidePanelSectionProps) {
	const titleNode = (
		<span className="text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)]">
			{title}
			{count !== undefined ? ` ${count}` : null}
		</span>
	);
	const content = (
		<div
			className={
				scrollable
					? "mt-2 flex min-h-0 min-w-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain"
					: "mt-2 flex min-w-0 flex-col gap-0.5"
			}
		>
			{children}
		</div>
	);
	return (
		<>
			{divider ? <AsidePanelDivider /> : null}
			{collapsible ? (
				<details
					open={defaultOpen}
					className={`kit-collapse group/aside-section min-w-0 pt-3 pb-2 ${
						scrollable
							? "flex min-h-0 flex-col [&[open]]:min-h-[var(--kit-aside-section-min)] [&:not([open])]:flex-none [&::details-content]:flex [&::details-content]:min-h-0 [&::details-content]:flex-auto [&::details-content]:flex-col"
							: "shrink-0"
					} ${className}`}
				>
					<summary className="flex min-w-0 cursor-pointer list-none select-none items-center gap-2 rounded-[var(--kit-radius-control)] px-2 py-0 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden">
						{titleNode}
						{indicator ? (
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
								strokeLinejoin="round"
								className="ml-auto size-3.5 shrink-0 text-[var(--kit-fg-muted)] transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none group-open/aside-section:rotate-90"
							>
								<path d="m9 6 6 6-6 6" />
							</svg>
						) : null}
					</summary>
					{content}
				</details>
			) : (
				<section
					className={`min-w-0 pt-3 pb-2 ${
						scrollable ? "flex min-h-[var(--kit-aside-section-min)] flex-col" : "shrink-0"
					} ${className}`}
				>
					<h3 className="m-0 flex min-w-0 shrink-0 items-center gap-2 px-2">{titleNode}</h3>
					{content}
				</section>
			)}
		</>
	);
}

/** 资源行（设计稿 DropdownItem）：高 36、内边距 6/12、图标与文案间距 8、圆角 12，文案 13/20。 */
const ROW_BASE =
	"flex min-h-9 min-w-0 items-center gap-2 rounded-[var(--kit-radius-control)] px-3 py-1.5 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)]";

/** 静态行；interactive 时带悬停底色（行内自带按钮时保持 false，由按钮承担交互态）。 */
export function AsidePanelRow({
	className = "",
	interactive = false,
	children,
	...props
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
	const hover = interactive
		? "transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)]"
		: "";
	return (
		<div {...props} className={`${ROW_BASE} ${hover} ${className}`}>
			{children}
		</div>
	);
}

/** 可点击行：整行按钮，保留悬停底色与键盘聚焦环。 */
export function AsidePanelRowButton({
	className = "",
	type = "button",
	children,
	...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
	return (
		<button
			type={type}
			{...props}
			className={`${ROW_BASE} w-full cursor-pointer border-0 bg-transparent text-left transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] ${className}`}
		>
			{children}
		</button>
	);
}
