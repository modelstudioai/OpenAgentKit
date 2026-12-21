import {
	ArrowsDiagonalIcon,
	CircleCheckFilledIcon,
	CodeHighlighter,
	CodeIcon,
	CopyIcon,
	DownloadIcon,
	ExitFullscreenIcon,
	PlayerPlayIcon,
	RefreshIcon,
	Tooltip,
	XIcon,
} from "@openagentpack/kit-chat-ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HtmlPreviewController } from "./use-html-preview.ts";

/** 复刻模型体验稿 WebPreview（reusability:false 稿内组件，故落 apps/web 特性层）：
 * 预览/代码双 tab + 沙箱 iframe，生成场景的流式跟打与「点卡片定位代码」留待后续批次。 */
export interface HtmlPreviewPanelProps {
	filename: string;
	/** SDK 下载完成后经宿主投递；null 表示仍在下载。 */
	blob: Blob | null;
	fullscreen: boolean;
	onToggleFullscreen(): void;
	onClose(): void;
	onSave(input: { filename: string; blob: Blob }): Promise<boolean>;
	onCopy(text: string): Promise<boolean>;
	/** 资源面板收起时预留 Layout 悬浮面板开关（常驻内容区 right-10/top-6）的槽位，
	 * 头部按钮组左移让开关落在工具条行内，避免叠压关闭按钮。 */
	reserveAsideToggleSpace?: boolean;
}

type PreviewMode = "preview" | "code";

/** 资源面板收起且非全屏时，头部右内边距让出 Layout 悬浮面板开关（常驻内容区 right-10/top-6）的槽位：
 * 开关占右缘 40-72px，按钮组需止于其左 8px；预览节右缘距内容区 12px，故 18 + 50 = 68px（4.25rem）。 */
function headerToggleSlotClass(reserve: boolean, fullscreen: boolean): string {
	return reserve && !fullscreen ? "md:pr-[4.25rem]" : "";
}

function toolbarButton(className: string, label: string, icon: ReactNode, onClick: () => void, disabled = false) {
	return (
		<Tooltip content={label}>
			<button
				type="button"
				aria-label={label}
				title={label}
				disabled={disabled}
				onClick={onClick}
				className={`grid size-8 shrink-0 place-items-center rounded-full text-[var(--kit-fg)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-fill-faint)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:pointer-events-none disabled:opacity-40 ${className}`}
			>
				{icon}
			</button>
		</Tooltip>
	);
}

export function HtmlPreviewPanel({
	filename,
	blob,
	fullscreen,
	onToggleFullscreen,
	onClose,
	onSave,
	onCopy,
	reserveAsideToggleSpace = false,
}: HtmlPreviewPanelProps) {
	const { t } = useTranslation("chat");
	const [mode, setMode] = useState<PreviewMode>("preview");
	const [code, setCode] = useState<string | null>(null);
	const [reloadNonce, setReloadNonce] = useState(0);
	const [indicator, setIndicator] = useState({ left: 0, width: 0 });
	const [feedback, setFeedback] = useState<{ button: "copy" | "download"; kind: "success" | "error" } | null>(null);
	const tabsRef = useRef<HTMLDivElement>(null);
	const previewTabRef = useRef<HTMLButtonElement>(null);
	const codeTabRef = useRef<HTMLButtonElement>(null);
	const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	// blob 读取为 UTF-8 文本：srcdoc 与代码视图共用；下载失败时按空内容兜底。
	useEffect(() => {
		let active = true;
		if (!blob) {
			setCode(null);
			return;
		}
		blob
			.text()
			.then((text) => {
				if (active) setCode(text);
			})
			.catch(() => {
				if (active) setCode("");
			});
		return () => {
			active = false;
		};
	}, [blob]);

	const measureIndicator = useCallback(() => {
		const btn = mode === "preview" ? previewTabRef.current : codeTabRef.current;
		if (!btn) return;
		const next = { left: btn.offsetLeft, width: btn.offsetWidth };
		setIndicator((prev) => (prev.left === next.left && prev.width === next.width ? prev : next));
	}, [mode]);
	useEffect(() => {
		measureIndicator();
	}, [measureIndicator]);
	// 窄容器下文字标签被容器查询隐藏，胶囊布局随之变化，需重新测量滑块
	useEffect(() => {
		const el = tabsRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => measureIndicator());
		observer.observe(el);
		return () => observer.disconnect();
	}, [measureIndicator]);

	useEffect(() => () => clearTimeout(feedbackTimer.current ?? undefined), []);

	const flash = (button: "copy" | "download", kind: "success" | "error") => {
		if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
		setFeedback({ button, kind });
		feedbackTimer.current = setTimeout(() => setFeedback(null), 1600);
	};
	const title = filename || "HTML";
	const downloadName = /\.[a-z0-9]+$/i.test(filename) ? filename : `${filename || "index"}.html`;
	const tabClass = (active: boolean) =>
		`relative z-10 inline-flex h-8 items-center gap-1 rounded-full px-3 text-[length:var(--kit-text-base)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] ${
			active ? "text-[var(--kit-fg)]" : "text-[var(--kit-fg-muted)]"
		}`;

	const handleDownload = async () => {
		if (!blob) return;
		flash("download", (await onSave({ filename: downloadName, blob })) ? "success" : "error");
	};
	const handleCopy = async () => {
		if (code === null) return;
		flash("copy", (await onCopy(code)) ? "success" : "error");
	};
	const feedbackIcon = (button: "copy" | "download", icon: ReactNode) => {
		if (!feedback || feedback.button !== button) return icon;
		return feedback.kind === "success" ? (
			<CircleCheckFilledIcon size={16} />
		) : (
			<XIcon size={16} className="text-[var(--kit-danger)]" />
		);
	};

	return (
		// 桌面为聊天右侧 1:1 分栏（拖拽分割线后续批次）；面板间距对齐稿 .previewPane
		// padding: 12px 12px 12px 0（上/右/下 12px）。移动端与全屏态整屏覆盖。
		<div
			className={
				fullscreen
					? "fixed inset-0 z-30 flex min-h-0 bg-[var(--kit-bg)] p-3"
					: "relative flex min-h-0 min-w-0 flex-1 max-md:fixed max-md:inset-0 max-md:z-30 max-md:bg-[var(--kit-bg)] max-md:p-3"
			}
		>
			<div className={`flex h-full min-h-0 w-full min-w-0 flex-col ${fullscreen ? "" : "md:py-3 md:pr-3"}`}>
				<section
					aria-label={t("htmlPreview.panelAria", { title })}
					className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-bg)]"
				>
					<header
						className={`@container flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--kit-border)] px-4.5 py-2 transition-[padding] duration-[var(--kit-duration-base)] ease-[var(--kit-ease-out)] motion-reduce:transition-none ${headerToggleSlotClass(reserveAsideToggleSpace, fullscreen)}`}
					>
						{/* 胶囊滑块 tab：滑块位移/宽度走冻结动效 token；激活态才渲染文字标签（稿 1081-62917）。
						 * 阴影对齐稿 .toggleIndicator：0 1px 2px 6%（--kit-shadow 是抽屉档位，过重）。 */}
						<div
							ref={tabsRef}
							className="relative inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--kit-fill-faint)] p-0.5"
						>
							<span
								aria-hidden="true"
								className="absolute top-0.5 bottom-0.5 left-0 z-0 rounded-full bg-[var(--kit-bg)] shadow-[0_1px_2px_rgb(0_0_0/0.06)] transition-[left,width] duration-[var(--kit-duration-base)] ease-[var(--kit-ease-out)] motion-reduce:transition-none"
								style={{ left: indicator.left, width: indicator.width }}
							/>
							<button
								ref={previewTabRef}
								type="button"
								aria-pressed={mode === "preview"}
								onClick={() => setMode("preview")}
								className={tabClass(mode === "preview")}
							>
								<PlayerPlayIcon size={16} />
								{mode === "preview" && (
									<span className="whitespace-nowrap @max-[360px]:hidden">{t("htmlPreview.preview")}</span>
								)}
							</button>
							<button
								ref={codeTabRef}
								type="button"
								aria-pressed={mode === "code"}
								onClick={() => setMode("code")}
								className={tabClass(mode === "code")}
							>
								<CodeIcon size={16} />
								{mode === "code" && (
									<span className="whitespace-nowrap @max-[360px]:hidden">{t("htmlPreview.code")}</span>
								)}
							</button>
						</div>
						<div className="flex items-center gap-2">
							{toolbarButton(
								"",
								t("htmlPreview.download"),
								feedbackIcon("download", <DownloadIcon size={16} />),
								() => void handleDownload(),
								!blob,
							)}
							{toolbarButton(
								"",
								t("htmlPreview.copy"),
								feedbackIcon("copy", <CopyIcon size={16} />),
								() => void handleCopy(),
								code === null,
							)}
							{toolbarButton(
								"",
								t("htmlPreview.refresh"),
								<RefreshIcon size={16} />,
								() => setReloadNonce((value) => value + 1),
								mode !== "preview",
							)}
							{toolbarButton(
								"",
								fullscreen ? t("htmlPreview.exitFullscreen") : t("htmlPreview.fullscreen"),
								fullscreen ? <ExitFullscreenIcon size={16} /> : <ArrowsDiagonalIcon size={16} />,
								onToggleFullscreen,
							)}
							{toolbarButton("", t("htmlPreview.close"), <XIcon size={16} />, onClose)}
						</div>
					</header>
					<div className="min-h-0 min-w-0 flex-1 overflow-hidden">
						{code === null ? (
							<div className="grid h-full place-items-center text-[length:var(--kit-text-base)] text-[var(--kit-fg-muted)]">
								{t("htmlPreview.loading")}
							</div>
						) : mode === "preview" ? (
							<iframe
								key={reloadNonce}
								className="h-full w-full border-0"
								title={t("htmlPreview.iframeTitle", { title })}
								// 不含 allow-same-origin：opaque origin 隔离同源存储与父页访问（稿同参数）。
								sandbox="allow-forms allow-modals allow-popups allow-presentation allow-scripts allow-downloads allow-pointer-lock"
								srcDoc={code}
							/>
						) : (
							<div className="h-full min-h-0 overflow-y-auto px-3 py-3">
								<CodeHighlighter header={false} lang="html" showLineNumbers copyable={false} className="my-0">
									{code}
								</CodeHighlighter>
							</div>
						)}
					</div>
					<span role="status" className="sr-only">
						{feedback?.kind === "success" ? t("htmlPreview.actionDone") : feedback ? t("htmlPreview.actionFailed") : ""}
					</span>
				</section>
			</div>
		</div>
	);
}

/** ChatView 的面板挂载点：无预览时不渲染，定位壳由 HtmlPreviewPanel 自持。 */
export function HtmlPreviewSlot({
	controller,
	reserveAsideToggleSpace,
}: {
	controller: HtmlPreviewController;
	reserveAsideToggleSpace?: boolean;
}) {
	if (!controller.state) return null;
	return (
		<HtmlPreviewPanel
			filename={controller.state.filename}
			blob={controller.state.blob}
			fullscreen={controller.fullscreen}
			onToggleFullscreen={controller.toggleFullscreen}
			onClose={controller.close}
			onSave={controller.save}
			onCopy={controller.copy}
			reserveAsideToggleSpace={reserveAsideToggleSpace}
		/>
	);
}
