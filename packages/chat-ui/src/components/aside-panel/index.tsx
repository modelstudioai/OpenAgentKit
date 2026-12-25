import {
	type ButtonHTMLAttributes,
	createContext,
	type HTMLAttributes,
	type ReactNode,
	useContext,
	useMemo,
} from "react";

/**
 * 右侧资源面板（设计稿 68:28061）：卡片内容与分区节奏的统一定义。
 *
 * 卡壳（灰底、描边、圆角及列留白）由 Layout 的 DesktopAside 提供；本组件负责卡内
 * 标题栏与滚动区：标题行 32、标题 16/500/24，滚动区左右 16、上 12、下 16，分区之间 gap 8。
 * 业务侧只组装分区与行，不再自行声明间距。
 */

export interface AsidePanelProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
	/** 面板标题（设计稿 16/500/24）。 */
	title: ReactNode;
	/** 移动端覆盖层的关闭按钮；桌面端常驻开关由 AsideToggle 渲染在内容区，不占标题行。 */
	closeButton?: ReactNode;
	/** 由宿主按页面保存的折叠分区 ID，配合 onSectionToggle 使用。 */
	collapsedSections?: ReadonlySet<string>;
	onSectionToggle?: (sectionId: string, open: boolean) => void;
	children: ReactNode;
}

const SectionState = createContext<Pick<AsidePanelProps, "collapsedSections" | "onSectionToggle">>({});

/** 标题固定，分区共享同一个滚动容器。 */
export function AsidePanel({
	title,
	closeButton,
	collapsedSections,
	onSectionToggle,
	children,
	className = "",
	...props
}: AsidePanelProps) {
	const state = useMemo(() => ({ collapsedSections, onSectionToggle }), [collapsedSections, onSectionToggle]);
	return (
		<aside {...props} className={`flex min-h-0 min-w-0 flex-1 flex-col ${className}`}>
			<div className="flex min-h-14 shrink-0 items-center gap-2 border-b border-[var(--kit-border-subtle)] px-4 md:mt-4 md:min-h-8 md:border-b-0">
				<span className="min-w-0 flex-1 truncate text-[length:var(--kit-text-heading)] leading-6 font-medium text-[var(--kit-fg)]">
					{title}
				</span>
				{closeButton}
			</div>
			<div
				data-kit-aside-scroll=""
				className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-4 pb-4 pt-4 md:pt-3"
			>
				<SectionState.Provider value={state}>{children}</SectionState.Provider>
			</div>
		</aside>
	);
}

/** 分隔线不再叠加纵向边距。 */
export function AsidePanelDivider() {
	return <div aria-hidden className="first:hidden shrink-0 border-t border-[var(--kit-border-subtle)]" />;
}

export interface AsidePanelSectionProps {
	title: ReactNode;
	/** 数量后缀（如「产物 3」）；不传不渲染。 */
	count?: number;
	/** 首个分区传 false，避免顶部分隔线。 */
	divider?: boolean;
	/** 标题行可折叠（员工端沿用 details 折叠）；缺省静态标题。 */
	collapsible?: boolean;
	/** 折叠分区默认展开；仅在 collapsible 时生效。 */
	defaultOpen?: boolean;
	/** 使用稳定 ID 保留分区折叠偏好，不跟随标题翻译或数量变化。 */
	sectionId?: string;
	/** 可折叠时是否显示展开箭头；需要「只点标题、不出图标」时传 false。 */
	indicator?: boolean;
	/** 在宿主有明确高度限制时允许正文独立滚动。多分区面板默认共享外层滚动区。
	 * 分区压缩时不低于「标题 + 一行」的高度，否则短面板里连一条数据都显示不全。 */
	scrollable?: boolean;
	children?: ReactNode;
	className?: string;
}

/** 分区标题与图标共用左边线，右侧箭头与面板开关同轴。 */
export function AsidePanelSection({
	title,
	count,
	divider = true,
	collapsible = false,
	defaultOpen = true,
	sectionId,
	indicator = true,
	scrollable = false,
	children,
	className = "",
}: AsidePanelSectionProps) {
	const { collapsedSections, onSectionToggle } = useContext(SectionState);
	const controlled = sectionId !== undefined && collapsedSections !== undefined && !!onSectionToggle;
	const open = controlled ? !collapsedSections.has(sectionId) : defaultOpen;
	const titleNode = (
		<>
			<span className="min-w-0 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-semibold text-[var(--kit-fg)] [overflow-wrap:anywhere]">
				{title}
			</span>
			{count !== undefined ? (
				<span className="shrink-0 text-[length:var(--kit-text-caption)] tabular-nums text-[var(--kit-fg-muted)]">
					{count}
				</span>
			) : null}
		</>
	);
	const content = (
		<div
			className={
				scrollable
					? "mt-1 flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain"
					: "mt-1 flex min-w-0 flex-col"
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
					open={open}
					onToggle={
						controlled
							? (event) => {
									const next = event.currentTarget.open;
									if (next !== open && event.currentTarget.isConnected) onSectionToggle(sectionId, next);
								}
							: undefined
					}
					className={`kit-collapse group/aside-section min-w-0 ${
						scrollable
							? "flex min-h-0 flex-col [&[open]]:min-h-[var(--kit-aside-section-min)] [&:not([open])]:flex-none [&::details-content]:flex [&::details-content]:min-h-0 [&::details-content]:flex-auto [&::details-content]:flex-col"
							: "shrink-0"
					} ${className}`}
				>
					<summary className="flex min-h-7 min-w-0 cursor-pointer list-none select-none items-center gap-2 rounded-[var(--kit-radius-control)] pr-2 py-0 pointer-coarse:min-h-10 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden">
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
					className={`min-w-0 ${
						scrollable ? "flex min-h-[var(--kit-aside-section-min)] flex-col" : "shrink-0"
					} ${className}`}
				>
					<h3 className="m-0 flex min-h-7 min-w-0 shrink-0 items-center gap-2">{titleNode}</h3>
					{content}
				</section>
			)}
		</>
	);
}

/** 静态资源行 32px，交互行保留 36px。等量负外距与内边距让悬停底色向两侧延伸。 */
const ROW_BASE =
	"-mx-1 flex min-w-0 items-center gap-2 rounded-[var(--kit-radius-control)] px-1 py-0.5 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)]";

/** 静态行；interactive 时带悬停底色（行内自带按钮时保持 false，由按钮承担交互态）。 */
export function AsidePanelRow({
	className = "",
	interactive = false,
	children,
	...props
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
	const hover = interactive
		? "min-h-9 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)]"
		: "min-h-8";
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
			className={`${ROW_BASE} min-h-9 cursor-pointer border-0 bg-transparent text-left transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] ${className}`}
		>
			{children}
		</button>
	);
}
