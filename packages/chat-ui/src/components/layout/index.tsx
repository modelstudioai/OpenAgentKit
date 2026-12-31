import { useIsMobile } from "@openagentkit/sdk/hooks";
import * as Dialog from "@radix-ui/react-dialog";
import { type HTMLAttributes, type ReactNode, useCallback, useEffect, useState } from "react";
import { SidebarCollapseIcon, SidebarExpandIcon } from "../icons/index.tsx";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import layoutStrings, { type LayoutStrings } from "./strings.ts";

export interface LayoutSidebarControls {
	/** 业务导航或会话选择完成后关闭移动抽屉。 */
	closeSidebar: () => void;
	/** 放入侧栏页头的关闭按钮；桌面端为 null。 */
	closeButton: ReactNode;
}

export interface LayoutAsideControls {
	/** 面板头关闭按钮：仅移动端覆盖层注入（Dialog.Close）；桌面端为 null——开关由 Layout 常驻渲染在内容区右上。 */
	closeButton: ReactNode;
}

export interface LayoutProps extends HTMLAttributes<HTMLDivElement> {
	/** 桌面常驻、移动端放入抽屉；同一时刻只挂载一份。缺省或 null 表示无侧栏的纯内容布局。 */
	sidebar?: ReactNode | ((controls: LayoutSidebarControls) => ReactNode) | null;
	/** 自定义页头，把 menuToggle 放入页头的操作插槽；页头通栏盖住内容区（含资源面板上方）。 */
	header?: (menuToggle: ReactNode) => ReactNode;
	/** 未提供 header 时移动端页头显示的标题。 */
	mobileTitle?: ReactNode;
	/** 移动抽屉的无障碍名称，同时用于打开与关闭按钮。 */
	sidebarLabel?: string;
	/** 受控确认弹窗；抽屉打开时进入其焦点范围，跨断点保持可见。 */
	dialogs?: ReactNode;
	/** 右侧资源面板：桌面为页头之下的停靠右列（与正文同面白色），移动端为右滑入的全屏覆盖层。 */
	aside?: ReactNode | ((controls: LayoutAsideControls) => ReactNode);
	/** 面板受控开合，缺省打开；桌面收起时列宽过渡到 0、内容保持挂载不丢状态。 */
	asideOpen?: boolean;
	/** 面板的无障碍名称，同时用于移动覆盖层标题与关闭按钮。 */
	asideLabel?: string;
	/** 面板开合回调。移动端默认标题栏提供打开按钮，自定义页头自行提供打开入口。 */
	onAsideOpenChange?: (open: boolean) => void;
	/** 默认适配移动可视视口；嵌入或原生宿主管理高度时可关闭。 */
	fitViewport?: boolean;
	children: ReactNode;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<LayoutStrings>;
}

function useVisualViewport(container: HTMLElement | null, enabled: boolean) {
	useEffect(() => {
		if (!container || !enabled) return;
		const viewport = window.visualViewport;
		const resize = () => {
			// 不随双指缩放缩小布局，保留浏览器原有放大和拖动行为。
			if (viewport && viewport.scale !== 1) return;
			const height = viewport?.height ?? window.innerHeight;
			if (height > 0) container.style.setProperty("--kit-viewport-height", `${height}px`);
		};
		resize();
		viewport?.addEventListener("resize", resize);
		window.addEventListener("resize", resize);
		return () => {
			viewport?.removeEventListener("resize", resize);
			window.removeEventListener("resize", resize);
			container.style.removeProperty("--kit-viewport-height");
		};
	}, [container, enabled]);
}

function MenuIcon({ close = false }: { close?: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			className="h-4 w-4 shrink-0"
		>
			<path d={close ? "m6 6 12 12M6 18 18 6" : "M4 6h16M4 12h16M4 18h16"} />
		</svg>
	);
}

const ASIDE_CLOSE_CLASSES =
	"grid size-8 shrink-0 place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-colors hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
const HEADER_BUTTON =
	"grid size-9 shrink-0 cursor-pointer place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-colors hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

/** 断点感知的抽屉关闭按钮；桌面端不渲染。必须挂在 Dialog.Root 内。 */
function SidebarCloseToggle({
	isMobile,
	label,
	strings,
}: {
	isMobile: boolean;
	label: string;
	strings: LayoutStrings;
}) {
	if (!isMobile) return null;
	return (
		<Dialog.Close asChild>
			<button
				type="button"
				aria-label={format(strings.closeAria, { label })}
				className="rounded-[var(--kit-radius-sm)] p-1 text-[var(--kit-fg-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
			>
				<MenuIcon close />
			</button>
		</Dialog.Close>
	);
}

/** 移动覆盖层的关闭按钮：经 Dialog.Close 触发 onAsideOpenChange(false)。 */
function AsideCloseButton({ label, strings }: { label: string; strings: LayoutStrings }) {
	return (
		<Dialog.Close asChild>
			<button type="button" aria-label={format(strings.closeAria, { label })} className={ASIDE_CLOSE_CLASSES}>
				<MenuIcon close />
			</button>
		</Dialog.Close>
	);
}

/** 断点感知的抽屉触发按钮；桌面端或无侧栏时都不渲染。必须挂在 Dialog.Root 内。 */
function SidebarMenuToggle({
	isMobile,
	hasSidebar,
	label,
	strings,
}: {
	isMobile: boolean;
	hasSidebar: boolean;
	label: string;
	strings: LayoutStrings;
}) {
	if (!isMobile || !hasSidebar) return null;
	return (
		<Dialog.Trigger asChild>
			<button
				type="button"
				aria-label={format(strings.openAria, { label })}
				title={format(strings.openAria, { label })}
				className={HEADER_BUTTON}
			>
				<MenuIcon />
			</button>
		</Dialog.Trigger>
	);
}

/** 页头：自定义 header 优先；缺省时仅移动端给标题栏，桌面端不渲染。 */
function LayoutHeader({
	header,
	menuToggle,
	isMobile,
	mobileTitle,
	mobileAside,
}: {
	header?: (menuToggle: ReactNode) => ReactNode;
	menuToggle: ReactNode;
	isMobile: boolean;
	mobileTitle: ReactNode;
	mobileAside?: ReactNode;
}) {
	if (!isMobile) return header?.(menuToggle) ?? null;
	if (header)
		return (
			<>
				{header(menuToggle)}
				{mobileAside}
			</>
		);
	return (
		<header className="flex min-h-16 shrink-0 items-center gap-2 border-b border-[var(--kit-border)] px-3">
			{menuToggle}
			<span className="min-w-0 flex-1 truncate text-[length:var(--kit-text-base)] font-medium">{mobileTitle}</span>
			{mobileAside}
		</header>
	);
}

/** 移动抽屉浮层；左侧滑出，内容由调用方组装。 */
function SidebarDrawer({ container, label, children }: { container: HTMLElement; label: string; children: ReactNode }) {
	return (
		<Dialog.Portal container={container}>
			<Dialog.Overlay className="fixed inset-0 z-40 bg-[var(--kit-overlay)]" />
			<Dialog.Content
				aria-describedby={undefined}
				className="fixed inset-y-0 left-0 z-40 flex w-64 max-w-full flex-col bg-[var(--kit-bg-subtle)] pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] shadow-[var(--kit-shadow)] [&>aside]:min-h-0 [&>aside]:flex-1"
			>
				<Dialog.Title className="sr-only">{label}</Dialog.Title>
				{children}
			</Dialog.Content>
		</Dialog.Portal>
	);
}

function renderAside(aside: LayoutProps["aside"], controls: LayoutAsideControls): ReactNode {
	if (!aside) return null;
	return typeof aside === "function" ? aside(controls) : aside;
}

export interface AsideToggleProps {
	/** 面板当前是否展开；展开时按钮文案为「收起」。 */
	open: boolean;
	onToggle: () => void;
	/** 收起态 aria/title（点击展开）。 */
	openLabel: string;
	/** 展开态 aria/title（点击收起）。 */
	closeLabel: string;
	/** 追加样式类；定位坐标由调用方容器决定（缺省常驻内容区右上）。 */
	className?: string;
}

/** 桌面内容区右上的面板开关（32 pill，设计稿 68:28064）：常驻同一坐标，不随面板开合
 * 移动——展开时显示右向箭头（SidebarExpandIcon），收起后显示左向箭头（SidebarCollapseIcon）成为展开入口；不依赖 Dialog。
 * top-6 / right-6 对齐面板标题栏（卡片外留白 8 + 标题栏内缩 16），纵向中心恒为 40px。 */
export function AsideToggle({ open, onToggle, openLabel, closeLabel, className = "" }: AsideToggleProps) {
	const aria = open ? closeLabel : openLabel;
	return (
		<button
			type="button"
			aria-label={aria}
			aria-expanded={open}
			title={aria}
			onClick={onToggle}
			className={`absolute top-6 right-6 z-10 grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] ${className}`}
		>
			{/* 面板开关：展开态（点击收起）用右向箭头，收起态（点击展开）用左向箭头。 */}
			{open ? <SidebarExpandIcon size={32} color="#14151C" /> : <SidebarCollapseIcon size={32} color="#14151C" />}
		</button>
	);
}

function AsideIcon({ open = false }: { open?: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="size-4"
		>
			<rect width="18" height="18" x="3" y="3" rx="2" />
			<path d="M15 3v18" />
			<path d={open ? "m9 9 3 3-3 3" : "m12 9-3 3 3 3"} />
		</svg>
	);
}

/** 桌面停靠右列：页头之下、与正文同处内容区容器（白底圆角块）内——列内上、右、下均留白 8，
 * 面板本体是与容器同圆角的内嵌灰卡（--kit-aside-card，设计稿 301:40733），开合走宽度过渡，内容保持挂载；
 * 收起后列宽 0 且不可聚焦。 */
export function DesktopAside({ open, children }: { open: boolean; children: ReactNode }) {
	return (
		<div
			className="h-full min-h-0 shrink-0 overflow-hidden transition-[width] duration-[var(--kit-duration-base)] ease-[var(--kit-ease-out)] motion-reduce:transition-none"
			style={{ width: open ? "var(--kit-aside-width)" : "0px" }}
		>
			<div
				inert={!open || undefined}
				className="flex h-full w-[var(--kit-aside-width)] min-h-0 flex-col py-2 pr-2 transition-[opacity,transform] duration-[var(--kit-duration-base)] ease-[var(--kit-ease-out)] motion-reduce:transition-none"
				style={open ? undefined : { opacity: 0, transform: "translateX(12px)" }}
			>
				<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--kit-radius-panel)] border border-[var(--kit-border)] bg-[var(--kit-aside-card)]">
					{children}
				</div>
			</div>
		</div>
	);
}

/** 移动端资源面板覆盖层：右滑入的全屏弹层（Portal，挂容器）；桌面面板由 DesktopAside
 * 在内容区容器内渲染，不走弹层。 */
function MobileAsideOverlay({
	container,
	open,
	label,
	triggerLabel,
	defaultHeader,
	onOpenChange,
	children,
}: {
	container: HTMLDivElement | null;
	open: boolean;
	label: string;
	triggerLabel: string;
	defaultHeader: boolean;
	onOpenChange?: (open: boolean) => void;
	children: ReactNode;
}) {
	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			{defaultHeader && onOpenChange && (
				<Dialog.Trigger asChild>
					<button type="button" aria-label={triggerLabel} title={triggerLabel} className={HEADER_BUTTON}>
						<AsideIcon />
					</button>
				</Dialog.Trigger>
			)}
			{container && (
				<Dialog.Portal container={container}>
					<Dialog.Content
						aria-describedby={undefined}
						className="fixed inset-0 z-40 flex flex-col bg-[var(--kit-bg)] pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] shadow-[var(--kit-shadow)] [animation:var(--kit-animate-panel-in)]"
					>
						<Dialog.Title className="sr-only">{label}</Dialog.Title>
						{children}
					</Dialog.Content>
				</Dialog.Portal>
			)}
		</Dialog.Root>
	);
}

/**
 * 侧栏与确认弹窗的挂载层：桌面侧栏常驻；移动端弹窗留在背景、抽屉打开时才进其焦点范围。
 * 无侧栏（纯内容布局）时移动端不出抽屉，也不留背景挂载点之外的多余节点。
 */
function SidebarLayers({
	isMobile,
	hasSidebar,
	container,
	sidebarLabel,
	open,
	sidebarContent,
	dialogs,
}: {
	isMobile: boolean;
	hasSidebar: boolean;
	container: HTMLElement | null;
	sidebarLabel: string;
	open: boolean;
	sidebarContent: ReactNode;
	dialogs: ReactNode;
}) {
	return (
		<>
			{!isMobile ? sidebarContent : null}
			{/* 抽屉打开时确认弹窗位于其焦点范围；关闭或跨断点时仍由调用方持有 pending。 */}
			{isMobile && !open ? dialogs : null}
			{isMobile && container && hasSidebar ? (
				<SidebarDrawer container={container} label={sidebarLabel}>
					{sidebarContent}
				</SidebarDrawer>
			) : null}
		</>
	);
}

/** 组装外壳根容器类名：默认适配移动可视视口，允许调用方追加。 */
function shellClassName(fitViewport: boolean, className: string | undefined): string {
	return `flex h-full min-h-0 overflow-hidden bg-[var(--kit-shell-bg)] ${fitViewport ? " max-md:max-h-[var(--kit-viewport-height,100dvh)]" : ""}${className ? ` ${className}` : ""}`;
}

/** 通用整页外壳：仅管理布局、抽屉、资源面板与视口，不持有路由、认证或会话数据。 */
export function Layout({
	sidebar,
	header,
	mobileTitle,
	sidebarLabel,
	dialogs,
	aside,
	asideOpen = true,
	asideLabel,
	onAsideOpenChange,
	fitViewport = true,
	children,
	className,
	strings: stringsOverride,
	...props
}: LayoutProps) {
	const strings = resolveStrings(layoutStrings, useKitLocale(), stringsOverride);
	const sidebarText = sidebarLabel ?? strings.sidebarLabel;
	const asideText = asideLabel ?? strings.asideLabel;
	const isMobile = useIsMobile();
	const hasSidebar = sidebar !== null && sidebar !== undefined;
	const hasAside = aside !== null && aside !== undefined;
	const [open, setOpen] = useState(false);
	const closeSidebar = useCallback(() => setOpen(false), []);
	const [container, setContainer] = useState<HTMLDivElement | null>(null);
	useVisualViewport(container, isMobile && fitViewport);
	useEffect(() => {
		// 抽屉与覆盖层状态不跨断点泄漏：回桌面收抽屉，进移动端收资源面板覆盖层。
		if (!isMobile) setOpen(false);
		else onAsideOpenChange?.(false);
	}, [isMobile, onAsideOpenChange]);
	const closeButton = <SidebarCloseToggle isMobile={isMobile} label={sidebarText} strings={strings} />;
	const menuToggle = (
		<SidebarMenuToggle isMobile={isMobile} hasSidebar={hasSidebar} label={sidebarText} strings={strings} />
	);
	const sidebarContent = (
		<>
			{typeof sidebar === "function" ? sidebar({ closeSidebar, closeButton }) : sidebar}
			{dialogs}
		</>
	);
	const asideContent = renderAside(aside, {
		closeButton: isMobile ? <AsideCloseButton label={asideText} strings={strings} /> : null,
	});
	return (
		<Dialog.Root open={open && isMobile} onOpenChange={setOpen}>
			<div {...props} ref={setContainer} className={shellClassName(fitViewport, className)}>
				<SidebarLayers
					isMobile={isMobile}
					hasSidebar={hasSidebar}
					container={container}
					sidebarLabel={sidebarText}
					open={open}
					sidebarContent={sidebarContent}
					dialogs={dialogs}
				/>
				<main className="flex min-h-0 min-w-0 flex-1 flex-col">
					{/* 断点切换只改变外壳样式和侧栏，保持聊天内容与输入焦点。桌面内容区容器（设计稿 301:40733）：上 12 右 12 下 8 左 0，左缘贴侧导航；
					 * 灰面由 main 提供，内部白底圆角块包住页头、正文与资源面板（页头属于圆角区域）。 */}
					<div className={isMobile ? "contents" : "flex min-h-0 min-w-0 flex-1 flex-col pb-2 pr-3 pt-3"}>
						<div
							className={
								isMobile
									? "contents"
									: "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--kit-radius-panel)] bg-[var(--kit-bg)]"
							}
						>
							<LayoutHeader
								header={header}
								menuToggle={menuToggle}
								isMobile={isMobile}
								mobileTitle={mobileTitle}
								mobileAside={
									isMobile &&
									hasAside && (
										<MobileAsideOverlay
											container={container}
											open={asideOpen}
											label={asideText}
											defaultHeader={!header}
											triggerLabel={format(strings.openAria, { label: asideText })}
											onOpenChange={onAsideOpenChange}
										>
											{asideContent}
										</MobileAsideOverlay>
									)
								}
							/>

							<div className="relative flex min-h-0 min-w-0 flex-1">
								{!isMobile && hasAside ? (
									<AsideToggle
										open={asideOpen}
										onToggle={() => onAsideOpenChange?.(!asideOpen)}
										openLabel={format(strings.openAria, { label: asideText })}
										closeLabel={format(strings.closeAria, { label: asideText })}
									/>
								) : null}
								<div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
								{!isMobile && hasAside ? <DesktopAside open={asideOpen}>{asideContent}</DesktopAside> : null}
							</div>
						</div>
					</div>
				</main>
			</div>
		</Dialog.Root>
	);
}
