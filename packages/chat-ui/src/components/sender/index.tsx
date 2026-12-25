import {
	MCP_INPUT_PREFIX,
	mcpInputMarkerRanges,
	SKILL_INPUT_PREFIX,
	type SkillInputMarker,
	skillInputMarkerRanges,
	skillInputTokens,
} from "@openagentkit/sdk/protocol";
import {
	type AriaAttributes,
	type AriaRole,
	type ClipboardEvent,
	createContext,
	type FocusEvent,
	Fragment,
	forwardRef,
	isValidElement,
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { resolveStrings, useKitLocale, useKitStrings } from "../kit-i18n/index.ts";
import senderStrings, { type SenderStrings } from "./strings.ts";

export type SenderSubmitType = "enter" | "shiftEnter" | false;
export type SenderSemantic = "root" | "prefix" | "input" | "suffix" | "footer";

interface SenderState {
	variant: "default" | "workspace";
	value: string;
	disabled: boolean;
	loading: boolean;
	submitDisabled: boolean;
	clear: () => void;
	cancel: () => void;
	/** 已按 locale 与调用方覆盖合并好的词典，叶子组件统一从这里取文案。 */
	strings: SenderStrings;
}

const SenderContext = createContext<SenderState>({
	variant: "default",
	value: "",
	disabled: true,
	loading: false,
	submitDisabled: true,
	clear: () => undefined,
	cancel: () => undefined,
	strings: senderStrings["zh-CN"],
});

/** workspace 输入 dock 的缩放态请求：Chat 依滚动位置（用户离底 ≥200px，模型体验稿
 * scaleOnBlur 状态机）写入；Sender 在未聚焦且草稿为空时收缩成紧凑态，聚焦/输入即展开。
 * 无 Provider 时为 false，Sender 也可用 scaleOnBlur prop 显式传入。 */
export const SenderScaleContext = createContext(false);

/** 读取环境缩放态请求。宿主需要附加门控（如附件面板展开时不缩放）时用它取值再传给 Sender。 */
export function useSenderScaleRequest(): boolean {
	return useContext(SenderScaleContext);
}

/** 缩放态生效结果回传：聚焦/内容闸门在 Sender 内部，dock 列宽等外层布局需要最终收缩与否。
 * Sender 把派生后的 scaled 经本上下文上报，Chat 据此让回底按钮行与胶囊同步收放。 */
export const SenderScaledChangeContext = createContext<(scaled: boolean) => void>(() => {});

function cx(...names: Array<string | false | undefined>): string {
	return names.filter(Boolean).join(" ");
}

const ACTION =
	"inline-flex shrink-0 items-center justify-center text-[length:var(--kit-text-base)] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";

function SendButton({ children }: { children?: ReactNode }) {
	const { value, disabled, loading, submitDisabled, variant, strings } = useContext(SenderContext);
	return (
		<button
			type="submit"
			disabled={disabled || loading || submitDisabled || !value.trim()}
			className={cx(
				ACTION,
				"bg-[var(--kit-accent)] font-semibold text-[var(--kit-accent-fg)] enabled:hover:opacity-80",
				variant === "workspace" ? "h-10 min-w-10 rounded-full px-2.5" : "rounded-[var(--kit-radius-sm)] px-4 py-2",
			)}
		>
			{children ?? (variant === "workspace" ? <SenderActionIcon action="send" /> : strings.send)}
		</button>
	);
}

function LoadingButton({ children }: { children?: ReactNode }) {
	const { cancel, variant, strings } = useContext(SenderContext);
	return (
		<button
			type="button"
			onClick={cancel}
			className={cx(
				ACTION,
				variant === "workspace"
					? "h-10 min-w-10 rounded-full px-2.5 bg-[var(--kit-accent)] text-[var(--kit-accent-fg)] hover:opacity-80"
					: "rounded-[var(--kit-radius-sm)] bg-[var(--kit-danger)] px-4 py-2 font-semibold text-[var(--kit-danger-fg)]",
			)}
		>
			{children ?? (variant === "workspace" ? <SenderActionIcon action="stop" /> : strings.stop)}
		</button>
	);
}

function SenderActionIcon({ action }: { action: "send" | "stop" }) {
	const { strings } = useContext(SenderContext);
	return (
		<>
			<span className="sr-only">{action === "send" ? strings.send : strings.stop}</span>
			<svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
				{action === "send" ? (
					<path strokeLinecap="round" strokeLinejoin="round" d="M12 19V5m-6 6 6-6 6 6" />
				) : (
					<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
				)}
			</svg>
		</>
	);
}

function ClearButton({ children }: { children?: ReactNode }) {
	const { value, disabled, clear, strings } = useContext(SenderContext);
	return (
		<button
			type="button"
			onClick={clear}
			disabled={disabled || !value}
			className={cx(
				ACTION,
				"rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] px-4 py-2 text-[var(--kit-fg-muted)]",
			)}
		>
			{children ?? strings.clear}
		</button>
	);
}

/** 根 form 定型类：variant 圆角、禁用底色与流光状态类集中在此，主组件保持复杂度限额内。
 * workspace 默认高 150（设计定值）：富余高度由上行 flex 拉伸 + 编辑区 h-full 吸收，
 * 正文增长仍按 rows 撑开。缩放态收成 56px 紧凑胶囊单行（模型体验稿：380ms 过渡，圆角随高收满）；
 * 宽度收窄由输入 dock 列（chat）统一承担——回底按钮行与胶囊同列收放，不能各自收。 */
function senderRootClassName(
	variant: "default" | "workspace",
	disabled: boolean,
	glow: boolean,
	scaled: boolean,
): string {
	return cx(
		"relative flex min-w-0 flex-col border border-[var(--kit-composer-border)] shadow-[var(--kit-composer-shadow)] [backdrop-filter:var(--kit-composer-backdrop-filter)]",
		variant === "workspace"
			? `transition-[min-height,max-height,border-radius] duration-[var(--kit-duration-scale)] ease-[var(--kit-ease-out)] ${
					scaled
						? "max-h-[var(--kit-sender-compact-height)] min-h-[var(--kit-sender-compact-height)] overflow-hidden rounded-[calc(var(--kit-sender-compact-height)/2)]"
						: "min-h-[150px] rounded-[var(--kit-radius-composer)]"
				}`
			: "rounded-[var(--kit-radius)]",
		disabled ? "bg-[var(--kit-bg-subtle)]" : "bg-[var(--kit-composer-bg)]",
		glow && (variant === "workspace" ? "kit-sender-glow kit-sender-glow--composer" : "kit-sender-glow"),
	);
}

/** 流光边框（履带式彩环）：描边环与光晕的几何/色表冻结在 theme.css（.kit-sender-glow 族），
 * 这里只把 loop = 2×实测宽度写入 --kit-glow-loop（镜像闭环接缝对齐要求）。 */
function SenderGlow({ active, rootRef }: { active: boolean; rootRef: RefObject<HTMLFormElement | null> }) {
	useEffect(() => {
		if (!active) return;
		const root = rootRef.current;
		if (!root) return;
		const sync = () => root.style.setProperty("--kit-glow-loop", `${root.offsetWidth * 2}px`);
		sync();
		const observer = new ResizeObserver(sync);
		observer.observe(root);
		return () => {
			observer.disconnect();
			root.style.removeProperty("--kit-glow-loop");
		};
	}, [active, rootRef]);
	if (!active) return null;
	return (
		<span aria-hidden="true" className="kit-sender-glow-halo">
			<span className="kit-sender-glow-halo-band" />
		</span>
	);
}

export interface SenderComponents {
	SendButton: typeof SendButton;
	LoadingButton: typeof LoadingButton;
	ClearButton: typeof ClearButton;
}

const COMPONENTS: SenderComponents = { SendButton, LoadingButton, ClearButton };

const EMPTY_NAMES: string[] = [];

/** 技能条目：名称必填，描述可选。候选弹层由调用方用 Suggestion 组合，Sender 只负责 chip 投影。 */
export interface SenderSkill {
	name: string;
	description?: string;
}

/** MCP 服务条目：与 SenderSkill 同形。`@name ` 标记投影成 chip，发送后保留在正文里表达意图（ADR-0016）。 */
export interface SenderMcpServer {
	name: string;
	description?: string;
}

export interface SenderSelection {
	start: number;
	end: number;
}

export interface BackspaceReplacement {
	value: string;
	caret: number;
}

/** 技能标记整体删除（ADR-0016）：光标落在标记内或紧随其后时一次退格删掉整个标记（含尾随
 * 分隔空格）；选区与标记相交时删除范围扩展到完整标记。其余形态返回 null，走原生退格。 */
export function atomicBackspace(
	value: string,
	selectionStart: number,
	selectionEnd: number,
	markers: readonly SkillInputMarker[],
): BackspaceReplacement | null {
	const start = Math.min(selectionStart, selectionEnd);
	const end = Math.max(selectionStart, selectionEnd);
	for (const marker of markers) {
		const wholeEnd = marker.end + (value[marker.end] === " " ? 1 : 0);
		const intersectsSelection = start !== end && start < wholeEnd && end > marker.start;
		const caretInside = start === end && start > marker.start && start <= marker.end;
		if (caretInside || intersectsSelection)
			return { value: value.slice(0, marker.start) + value.slice(wholeEnd), caret: marker.start };
	}
	return null;
}

/** 技能图标：立方体（与添加菜单/候选弹层的技能 icon 同形，24 viewBox、1.5 描边、currentColor）。 */
export function SkillGlyph({ className }: { className?: string }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			className={className}
		>
			<path
				strokeLinecap="round"
				strokeLinejoin="round"
				d="M16.5 9.4 7.55 4.24M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96 12 12.01l8.73-5.05M12 22.08V12"
			/>
		</svg>
	);
}

/** MCP 图标：扳手（与添加菜单/候选弹层的 MCP icon 同形，24 viewBox、1.5 描边、currentColor）。 */
export function McpGlyph({ className }: { className?: string }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			className={className}
		>
			<path
				strokeLinecap="round"
				strokeLinejoin="round"
				d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
			/>
		</svg>
	);
}

/** 技能标记整体退格：命中原子删除时改写草稿（chip 随 rebuild 消失）并恢复光标；返回是否已消费该按键。 */
function atomicBackspaceKeyDown(
	event: KeyboardEvent<HTMLDivElement>,
	value: string,
	markers: readonly SkillInputMarker[],
	commit: (next: string, caret: number) => void,
): boolean {
	const el = event.currentTarget;
	const { start, end } = selectionOffsets(el);
	const atomic = atomicBackspace(value, start, end, markers);
	if (!atomic) return false;
	event.preventDefault();
	commit(atomic.value, atomic.caret);
	return true;
}

/** 提交载荷：正文里的输入标记派生技能名（skillInputTokens，首现顺序去重）；无标记时省略。 */
function derivedSkillPayload(value: string, skillNames: readonly string[]): string[] | undefined {
	const derived = skillInputTokens(value, skillNames);
	return derived.length ? derived : undefined;
}

/** 结构化占位片段：字符串为普通文本，`{ tag }` 渲染成描边小芯片（设计稿 68-21663 的 /、@ 提示）。 */
export type SenderPlaceholderSegment = string | { tag: string };

export interface SenderProps {
	/** workspace 将编辑区与底部工具栏分开；默认保留单行组合布局。 */
	variant?: "default" | "workspace";
	/** 缩放态请求（模型体验稿 scaleOnBlur）：workspace 下未聚焦且草稿为空时收缩成 56px 紧凑单行，
	 * 聚焦/输入即以 380ms 过渡展开；缺省读 SenderScaleContext（Chat dock 接线），false 关闭。 */
	scaleOnBlur?: boolean;
	value?: string;
	defaultValue?: string;
	onChange?: (value: string) => void;
	/** 不会自动清空输入；受控用法在回调里重置 value，非受控用 ref.clear()。
	 * 第二参数是从正文标记派生的技能名（skillInputTokens，按首现顺序去重），无标记时省略。 */
	onSubmit?: (message: string, skills?: string[]) => void;
	onCancel?: () => void;
	/** 先于内置提交逻辑执行；调用 event.preventDefault() 可阻止本次回车提交 */
	onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
	/** 粘贴内容包含文件时触发，并阻止把文件名写进输入框 */
	onPasteFile?: (files: File[]) => void;
	loading?: boolean;
	/** 流光边框（履带式彩环）：描边环与光晕几何见 theme.css 的 .kit-sender-glow 族。默认开启，业务可传 false 关闭。 */
	glow?: boolean;
	/** 仅禁止发送，输入仍可编辑；用于连接恢复和等待审批时保留草稿。 */
	submitDisabled?: boolean;
	/** 禁止输入与发送；loading 时仍可点击停止。 */
	disabled?: boolean;
	readOnly?: boolean;
	/** 占位文案：字符串走编辑区 ::before；数组渲染「文本 + tag 芯片」overlay，仅空草稿显示。
	 *  缺省按 submitType 取 strings 内置文案。 */
	placeholder?: string | SenderPlaceholderSegment[];
	/** 当前 Agent 已绑定技能与 MCP 服务；已知 `/name ` 与 `@name ` 标记分别投影成 chip 节点
	 *  （contenteditable 原子内联块）。候选弹层与插入行为由调用方用 Suggestion 组合（ADR-0016）。
	 *  技能标记提交时派生为 skills 载荷；MCP 标记是意图标记，保留在正文里随消息发送。 */
	skills?: SenderSkill[];
	/** 当前 Agent 可用的 MCP 服务；`@name ` 标记投影成扳手 chip，见 skills 注释。 */
	mcpServers?: SenderMcpServer[];
	/** 编辑区选区变化（value 文本 offset）；配合 Suggestion 的 value/caret 自动触发使用。 */
	onSelectionChange?: (selection: SenderSelection) => void;
	submitType?: SenderSubmitType;
	/** 覆盖组件内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<SenderStrings>;
	autoSize?: boolean | { minRows?: number; maxRows?: number };
	inputProps?: AriaAttributes & { id?: string; role?: AriaRole };
	prefix?: ReactNode;
	suffix?: ReactNode | false | ((origin: ReactNode, info: { components: SenderComponents }) => ReactNode);
	header?: ReactNode;
	footer?: ReactNode | ((info: { components: SenderComponents }) => ReactNode);
	className?: string;
	classNames?: Partial<Record<SenderSemantic, string>>;
}

export interface SenderRef {
	nativeElement: HTMLFormElement | null;
	inputElement: HTMLDivElement | null;
	focus: () => void;
	blur: () => void;
	clear: () => void;
	insert: (text: string) => void;
	/** 替换 value 中的 [start, end) 并恢复光标；用于 Suggestion 选中后插入技能标记。 */
	replaceRange: (start: number, end: number, text: string) => void;
}

function rowRange(autoSize: SenderProps["autoSize"]): [number, number] {
	if (autoSize === false) return [1, 1];
	if (autoSize === true) return [1, Number.POSITIVE_INFINITY];
	return [autoSize?.minRows ?? 1, autoSize?.maxRows ?? 6];
}

/** 布局与输入逻辑分离，切换样式时仍复用同一编辑区与提交合同。
 * scaled（workspace 缩放态）收成紧凑单行（模型体验稿）：前缀只保留首个工具位（「+ 编辑区 发送」
 * 一行），工具栏行折叠到 0 高并清空内容——避免发送按钮在折叠行里残留可聚焦副本。 */

/** 取 prefix 树首个可渲染节点：消费方通常用 Fragment 包一组工具位，缩放态只渲染首位时需展开。 */
function firstPrefixItem(node: ReactNode): ReactNode {
	if (Array.isArray(node)) return node.length > 0 ? firstPrefixItem(node[0]) : null;
	if (isValidElement(node) && node.type === Fragment) {
		return firstPrefixItem((node.props as { children?: ReactNode }).children);
	}
	return node;
}

/** workspace 主行内边距：缩放态收成单行居中，展开态只留顶部 12px 给工具栏行。 */
function workspaceRowClass(scaled: boolean): string {
	return `px-3 transition-[padding] duration-[var(--kit-duration-scale)] ease-[var(--kit-ease-out)] ${
		scaled ? "items-center gap-2 py-2" : "kit-sender-main pt-3"
	}`;
}

/** 工具栏行折叠动画的 grid 行数：缩放态 0fr 收起，展开态 1fr 撑开。 */
function toolbarRowsClass(scaled: boolean): string {
	return `grid transition-[grid-template-rows] duration-[var(--kit-duration-scale)] ease-[var(--kit-ease-out)] ${
		scaled ? "grid-rows-[0fr]" : "grid-rows-[1fr]"
	}`;
}

function SenderInputLayout({
	variant,
	scaled,
	prefix,
	suffix,
	classNames,
	children,
}: {
	variant: SenderProps["variant"];
	scaled: boolean;
	prefix: ReactNode;
	suffix: ReactNode;
	classNames: NonNullable<SenderProps["classNames"]>;
	children: ReactNode;
}) {
	const workspace = variant === "workspace";
	const trailing =
		suffix === false ? null : <div className={cx("flex shrink-0 items-center gap-2", classNames.suffix)}>{suffix}</div>;
	const inlineLeading =
		prefix && (!workspace || scaled) ? (
			<div className={cx("flex h-8 shrink-0 items-center", classNames.prefix)}>
				{/* 缩放态只渲染首个前缀项（「+ 编辑区 发送」一行）：不渲染而非 CSS 隐藏——与工具栏行
				    清空同一哲学，也避免消费方按钮自带 display 与收纳规则同特异性打架；其余项留在
				    展开态工具栏行。要换保留项时把想保留的放 prefix 首位。 */}
				{scaled ? firstPrefixItem(prefix) : prefix}
			</div>
		) : null;
	return (
		<>
			<div className={cx("flex min-w-0 flex-1", workspace ? workspaceRowClass(scaled) : "items-end gap-2 p-2")}>
				{inlineLeading}
				{children}
				{workspace && !scaled ? null : trailing}
			</div>
			{workspace ? (
				<div className={cx(toolbarRowsClass(scaled))}>
					<div className="overflow-hidden">
						{scaled ? null : (
							<div className="kit-sender-toolbar flex min-w-0 items-center justify-between gap-3 px-3 pb-3 pt-2">
								<div className={cx("flex min-w-0 flex-1 flex-wrap items-center gap-2", classNames.prefix)}>
									{prefix}
								</div>
								{trailing}
							</div>
						)}
					</div>
				</div>
			) : null}
		</>
	);
}

/** ref 句柄：getter 读实时 DOM；clear/insert/replaceRange 复用受控 update 语义。 */
function senderHandle(
	rootRef: RefObject<HTMLFormElement | null>,
	inputRef: RefObject<HTMLDivElement | null>,
	update: (next: string) => void,
	value: string,
	commit: (next: string, caret: number | null) => void,
): SenderRef {
	return {
		get nativeElement() {
			return rootRef.current;
		},
		get inputElement() {
			return inputRef.current;
		},
		focus: () => inputRef.current?.focus(),
		blur: () => inputRef.current?.blur(),
		clear: () => update(""),
		insert: (text: string) => {
			const el = inputRef.current;
			if (!el) return update(value + text);
			const { start, end } = selectionOffsets(el);
			update(value.slice(0, start) + text + value.slice(end));
		},
		replaceRange: (start, end, text) => {
			commit(value.slice(0, start) + text + value.slice(end), start + text.length);
		},
	};
}

/** 行高自适应（contenteditable 版）：按 min/maxRows 撑 min/max 高度，内容增长自然撑开、超出滚动。 */
function useAutoRows(inputRef: RefObject<HTMLDivElement | null>, minRows: number, maxRows: number) {
	useLayoutEffect(() => {
		const node = inputRef.current;
		if (!node) return;
		const resize = () => {
			if (node.clientWidth === 0) return;
			const style = getComputedStyle(node);
			const line = Number.parseFloat(style.lineHeight);
			if (!Number.isFinite(line) || line <= 0) return;
			const pad = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
			node.style.minHeight = `${minRows * line + pad}px`;
			node.style.maxHeight = Number.isFinite(maxRows) ? `${maxRows * line + pad}px` : "";
		};
		resize();
		const observer = new ResizeObserver(resize);
		observer.observe(node);
		return () => observer.disconnect();
	}, [minRows, maxRows, inputRef.current]);
}

const CHIP_CLASS =
	"inline-flex min-h-6 select-none items-center gap-2 rounded-[var(--kit-radius-chip)] bg-[var(--kit-skill-chip-bg)] px-2 align-baseline text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-skill-chip-fg)]";

const SVG_NS = "http://www.w3.org/2000/svg";
const GLYPH_PATHS: Record<ChipKind, string[]> = {
	// 立方体（与添加菜单/候选弹层的技能 icon 同形）、扳手（MCP icon 同形）；24 viewBox、1.5 描边、currentColor。
	skill: [
		"M16.5 9.4 7.55 4.24M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96 12 12.01l8.73-5.05M12 22.08V12",
	],
	mcp: [
		"M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
	],
};

type ChipKind = "skill" | "mcp";

interface ProjectedMarker {
	kind: ChipKind;
	name: string;
	start: number;
	end: number;
}

/** 合并技能与 MCP 两种输入标记，按位置排序；chip 投影与原子删除共用。 */
function projectedMarkers(
	value: string,
	skillNames: readonly string[],
	mcpNames: readonly string[],
): ProjectedMarker[] {
	return [
		...skillInputMarkerRanges(value, skillNames).map((marker): ProjectedMarker => ({ ...marker, kind: "skill" })),
		...mcpInputMarkerRanges(value, mcpNames).map((marker): ProjectedMarker => ({ ...marker, kind: "mcp" })),
	].sort((a, b) => a.start - b.start);
}

function chipInfo(node: Node): { kind: ChipKind; name: string } | null {
	if (node.nodeType !== Node.ELEMENT_NODE) return null;
	const el = node as HTMLElement;
	if (el.dataset.skill !== undefined) return { kind: "skill", name: el.dataset.skill };
	if (el.dataset.mcp !== undefined) return { kind: "mcp", name: el.dataset.mcp };
	return null;
}

function chipPrefix(kind: ChipKind): string {
	return kind === "skill" ? SKILL_INPUT_PREFIX : MCP_INPUT_PREFIX;
}

/** chip 节点：contenteditable=false 的原子内联块（图标 + 名称），与消息气泡 chip 同款视觉。
 *  dataset 按记号种别记名（skill / mcp），序列化时还原对应前缀的标记文本。 */
function makeChipNode(name: string, kind: ChipKind): HTMLElement {
	const chip = document.createElement("span");
	if (kind === "skill") chip.dataset.skill = name;
	else chip.dataset.mcp = name;
	chip.contentEditable = "false";
	chip.className = CHIP_CLASS;
	const glyph = document.createElementNS(SVG_NS, "svg");
	glyph.setAttribute("aria-hidden", "true");
	glyph.setAttribute("viewBox", "0 0 24 24");
	glyph.setAttribute("fill", "none");
	glyph.setAttribute("stroke", "currentColor");
	glyph.setAttribute("stroke-width", "1.5");
	glyph.setAttribute("class", "size-3 shrink-0");
	for (const d of GLYPH_PATHS[kind]) {
		const path = document.createElementNS(SVG_NS, "path");
		path.setAttribute("stroke-linecap", "round");
		path.setAttribute("stroke-linejoin", "round");
		path.setAttribute("d", d);
		glyph.append(path);
	}
	const label = document.createElement("span");
	label.textContent = name;
	chip.append(glyph, label);
	return chip;
}

/** 流内节点在 value 文本里的长度：chip 序列化为 `/name ` 或 `@name `（标记本体），文本按长度，其余 0。 */
function nodeTextLength(node: Node): number {
	const chip = chipInfo(node);
	if (chip) return chipPrefix(chip.kind).length + chip.name.length + 1;
	return node.nodeType === Node.TEXT_NODE ? (node.textContent?.length ?? 0) : 0;
}

/** 前序遍历编辑区流内容：chip 作为单节点（子树跳过），文本与 br 逐节点，返回 true 时停止。 */
function forEachFlow(root: HTMLElement, visit: (node: Node) => boolean | undefined): void {
	const walk = (node: Node): boolean => {
		for (const child of Array.from(node.childNodes)) {
			if (chipInfo(child) || child.nodeType === Node.TEXT_NODE || child.nodeName === "BR") {
				if (visit(child) === true) return true;
			} else if (child.nodeType === Node.ELEMENT_NODE && walk(child)) {
				return true;
			}
		}
		return false;
	};
	walk(root);
}

/** 浏览器原生换行会生成 div/p 行块（Enter 与 Playwright fill 均如此），按行拼接。 */
function isBlockElement(node: Node): node is HTMLElement {
	return node.nodeType === Node.ELEMENT_NODE && /^(DIV|P)$/.test((node as HTMLElement).tagName);
}

function inlineText(node: Node): string {
	const chip = chipInfo(node);
	if (chip) return `${chipPrefix(chip.kind)}${chip.name} `;
	if (node.nodeName === "BR") return "\n";
	if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
	let out = "";
	for (const child of Array.from(node.childNodes)) out += inlineText(child);
	return out;
}

function blockLines(parent: Node): string[] {
	const lines: string[] = [];
	let current = "";
	let hasInline = false;
	const flush = () => {
		if (!hasInline) return;
		lines.push(current);
		current = "";
		hasInline = false;
	};
	for (const child of Array.from(parent.childNodes)) {
		if (isBlockElement(child)) {
			flush();
			// 空行由浏览器渲染成只含一个 br 的行块；它是一个空行而不是额外换行。
			if (child.childNodes.length === 1 && child.firstChild?.nodeName === "BR") lines.push("");
			else lines.push(...blockLines(child));
			continue;
		}
		current += inlineText(child);
		hasInline = true;
	}
	flush();
	return lines;
}

/** 编辑区 DOM → 草稿文本：chip 还原为 `/name ` / `@name ` 标记，br 与行块还原为换行；纯换行内容按空草稿。
 *  导出仅供测试与宿主投影核对，不属于公共组件 API（index.ts 不转发）。 */
export function serializeEditable(root: HTMLElement): string {
	const out = blockLines(root).join("\n");
	return /^\n*$/.test(out) ? "" : out;
}

/** 草稿文本 → 编辑区 DOM：已知技能与 MCP 标记渲染成 chip 节点，其余为文本节点；空内容放占位 br。
 *  导出仅供测试与宿主投影核对，不属于公共组件 API（index.ts 不转发）。 */
export function renderValueInto(
	root: HTMLElement,
	value: string,
	skillNames: readonly string[],
	mcpNames: readonly string[],
): void {
	root.textContent = "";
	let cursor = 0;
	for (const marker of projectedMarkers(value, skillNames, mcpNames)) {
		if (marker.start > cursor) root.append(document.createTextNode(value.slice(cursor, marker.start)));
		root.append(makeChipNode(marker.name, marker.kind));
		// 分隔空格归 chip 所有（serializeEditable 记标记全长），不落进下一文本节点。
		cursor = marker.end + (value[marker.end] === " " ? 1 : 0);
	}
	if (cursor < value.length) root.append(document.createTextNode(value.slice(cursor)));
}

/** DOM 位置 → value 文本 offset：chip 记其标记长度，落点在 chip 内部按其边界归位。 */
function textOffsetAt(root: HTMLElement, container: Node, offsetInContainer: number): number {
	let total = 0;
	let found: number | null = null;
	forEachFlow(root, (node) => {
		if (node === container) {
			found = total + offsetInContainer;
			return true;
		}
		total += nodeTextLength(node);
		return false;
	});
	if (found !== null) return found;
	if (container === root) {
		let index = 0;
		let acc = 0;
		let boundary: number | null = null;
		forEachFlow(root, (node) => {
			if (index >= offsetInContainer) {
				boundary = acc;
				return true;
			}
			acc += nodeTextLength(node);
			index++;
			return false;
		});
		return boundary ?? acc;
	}
	return total;
}

/** 当前选区在 value 文本中的 [start, end]（未聚焦时 0,0）。 */
function selectionOffsets(root: HTMLElement): { start: number; end: number } {
	const selection = window.getSelection();
	if (!selection || selection.rangeCount === 0) return { start: 0, end: 0 };
	const range = selection.getRangeAt(0);
	if (!root.contains(range.startContainer)) return { start: 0, end: 0 };
	const start = textOffsetAt(root, range.startContainer, range.startOffset);
	const end = textOffsetAt(root, range.endContainer, range.endOffset);
	return { start: Math.min(start, end), end: Math.max(start, end) };
}

/** 把光标放到 value 文本 offset 处：落在文本内取精确位置，落在 chip 边界取其前停靠点。
 *  编辑器未聚焦时不动全局选区——外部清空草稿不应抢走他处的光标。 */
function setCaretAtTextOffset(root: HTMLElement, offset: number): void {
	const selection = window.getSelection();
	if (!selection) return;
	const active = document.activeElement;
	if (active !== root && !(active && root.contains(active))) return;
	const range = document.createRange();
	let total = 0;
	let done = false;
	forEachFlow(root, (node) => {
		const len = nodeTextLength(node);
		if (node.nodeType === Node.TEXT_NODE && total + len >= offset) {
			range.setStart(node, offset - total);
			done = true;
			return true;
		}
		if (chipInfo(node) && total === offset) {
			range.setStart(node, 0);
			done = true;
			return true;
		}
		total += len;
		return false;
	});
	if (!done) range.setStart(root, root.childNodes.length);
	range.collapse(true);
	selection.removeAllRanges();
	selection.addRange(range);
}

/** Enter 提交判定：返回“该不该提交”，而不是“这键我处理过了”——返回后者会让 Shift+Enter
 *  插入换行的同一次按键把消息一起发出去。contenteditable 的默认回车产生块级元素，
 *  因此换行统一阻止默认行为后改为插入 br。 */
function submitKeyDown(event: KeyboardEvent<HTMLDivElement>, submitType: SenderSubmitType): boolean {
	if (event.key !== "Enter" || submitType === false) return false;
	const shouldSubmit = submitType === "enter" ? !event.shiftKey : event.shiftKey;
	event.preventDefault();
	if (!shouldSubmit) document.execCommand("insertLineBreak");
	return shouldSubmit;
}

/** value↔DOM 同步：编辑动作（原子退格、选技能）改 value 后由 effect 重建 DOM 并恢复光标。
 *  DOM 是编辑态的源，value 是其序列化投影；一致时不动 DOM（光标由浏览器管理）。 */
function useEditableProjection(
	inputRef: RefObject<HTMLDivElement | null>,
	value: string,
	skillNames: readonly string[],
	mcpNames: readonly string[],
	update: (next: string) => void,
	onCaret?: (caret: number) => void,
) {
	const pendingCaret = useRef<number | null>(null);
	const onCaretRef = useRef(onCaret);
	onCaretRef.current = onCaret;
	const commit = (next: string, caret: number | null = null) => {
		pendingCaret.current = caret;
		update(next);
	};
	useLayoutEffect(() => {
		const el = inputRef.current;
		if (!el) return;
		// 空草稿时编辑残骸（br、空文本节点）也要清掉：残骸会把光标顶到占位符后面。
		const stale = serializeEditable(el) !== value || (value === "" && el.firstChild !== null);
		if (!stale) {
			pendingCaret.current = null;
			return;
		}
		renderValueInto(el, value, skillNames, mcpNames);
		const caret = pendingCaret.current ?? (value === "" ? 0 : null);
		pendingCaret.current = null;
		if (caret !== null) {
			setCaretAtTextOffset(el, caret);
			onCaretRef.current?.(caret);
		}
	}, [value, skillNames, mcpNames, inputRef]);
	return commit;
}

/** 提交守卫：禁用/加载/显式禁发/空草稿都不发。 */
function canSubmit(state: {
	disabled: boolean;
	readOnly: boolean;
	loading: boolean;
	submitDisabled: boolean;
	value: string;
}): boolean {
	return !state.disabled && !state.readOnly && !state.loading && !state.submitDisabled && state.value.trim().length > 0;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 缩放态手感闸门与布局分支随 variant 成对出现
const InternalSender = forwardRef<SenderRef, SenderProps>(function Sender(
	{
		variant = "default",
		scaleOnBlur: scaleOnBlurProp,
		value: controlledValue,
		defaultValue = "",
		onChange,
		onSubmit,
		onCancel,
		onKeyDown,
		onPasteFile,
		loading = false,
		glow = true,
		submitDisabled = false,
		disabled = false,
		readOnly = false,
		placeholder,
		skills,
		mcpServers,
		onSelectionChange,
		submitType = "enter",
		autoSize,
		inputProps,
		prefix,
		suffix,
		header,
		footer,
		className,
		classNames = {},
		strings: stringsOverride,
	},
	ref,
) {
	const [innerValue, setInnerValue] = useState(defaultValue);
	const value = controlledValue ?? innerValue;
	const rootRef = useRef<HTMLFormElement>(null);
	const inputRef = useRef<HTMLDivElement>(null);
	const strings = resolveStrings(senderStrings, useKitLocale(), stringsOverride);
	// data-placeholder 只接受字符串：数组形态不设置（::before 缺 attr 不渲染），占位交给 overlay。
	const placeholderText =
		typeof placeholder === "string" || placeholder === undefined
			? (placeholder ??
				(submitType === "enter"
					? strings.placeholderEnter
					: submitType === "shiftEnter"
						? strings.placeholderShiftEnter
						: strings.placeholderPlain))
			: undefined;
	// 缩放态（模型体验稿 scaleOnBlur && !expanded && !hasContent 的组件内等价）：请求成立且
	// 编辑区未聚焦、草稿为空才收缩；聚焦/输入即展开。仅 workspace 形态有缩放语义。
	const ambientScale = useContext(SenderScaleContext);
	const scaleRequest = scaleOnBlurProp ?? ambientScale;
	const [editorFocused, setEditorFocused] = useState(false);
	const blurTimerRef = useRef(0);
	const handleFocusCapture = useCallback((event: FocusEvent<HTMLElement>) => {
		// 工具栏弹层通过 Portal 挂在表单外，React 仍会捕获其焦点。保留当前展开态，
		// 避免失焦计时器收起工具栏并卸载弹层；紧凑态只有进入编辑区才主动展开。
		if (blurTimerRef.current) {
			clearTimeout(blurTimerRef.current);
			blurTimerRef.current = 0;
		}
		if (event.target === inputRef.current) setEditorFocused(true);
	}, []);
	const handleBlurCapture = useCallback(() => {
		// 延迟到下一个宏任务：失焦后焦点常立即落回表单内部（工具栏按钮、候选弹层），避免闪烁。
		if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
		blurTimerRef.current = window.setTimeout(() => {
			blurTimerRef.current = 0;
			const root = rootRef.current;
			const active = document.activeElement;
			if (root && (root === active || root.contains(active))) return;
			setEditorFocused(false);
		}, 0);
	}, []);
	useEffect(
		() => () => {
			if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
		},
		[],
	);
	const scaled = variant === "workspace" && scaleRequest && !editorFocused && value.trim().length === 0;
	const reportScaled = useContext(SenderScaledChangeContext);
	useEffect(() => {
		reportScaled(scaled);
		return () => reportScaled(false);
	}, [reportScaled, scaled]);
	const skillNames = useMemo(() => skills?.map((skill) => skill.name) ?? EMPTY_NAMES, [skills]);
	const mcpNames = useMemo(() => mcpServers?.map((server) => server.name) ?? EMPTY_NAMES, [mcpServers]);
	const markers = projectedMarkers(value, skillNames, mcpNames);

	const update = (next: string) => {
		if (controlledValue === undefined) setInnerValue(next);
		onChange?.(next);
	};
	const selectionRef = useRef(onSelectionChange);
	selectionRef.current = onSelectionChange;
	const commit = useEditableProjection(inputRef, value, skillNames, mcpNames, update, (caret) =>
		selectionRef.current?.({ start: caret, end: caret }),
	);
	const reportSelection = () => {
		const el = inputRef.current;
		if (!el) return;
		selectionRef.current?.(selectionOffsets(el));
	};
	const submit = () => {
		if (!canSubmit({ disabled, readOnly, loading, submitDisabled, value })) return;
		onSubmit?.(value, derivedSkillPayload(value, skillNames));
	};

	useImperativeHandle(ref, () => senderHandle(rootRef, inputRef, update, value, commit));

	const handleEditKeys = (event: KeyboardEvent<HTMLDivElement>): boolean => {
		// 技能 chip 是原子整体：退格落在标记内或紧随其后时整体删除，不做逐字符拆解（ADR-0016）。
		return event.key === "Backspace" && editable && atomicBackspaceKeyDown(event, value, markers, commit);
	};
	const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		onKeyDown?.(event);
		// 输入法合成中的回车用于确认候选词；Safari 在合成结束后补发 keyCode 229 的 keydown
		const composing = event.nativeEvent.isComposing || event.keyCode === 229;
		if (composing || event.defaultPrevented) return;
		if (handleEditKeys(event)) return;
		if (submitKeyDown(event, submitType)) submit();
	};
	const handleInput = () => {
		const el = inputRef.current;
		if (!el) return;
		const next = serializeEditable(el);
		update(next);
		reportSelection();
	};
	const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
		if (!editable) return;
		const files = Array.from(event.clipboardData.files);
		if (files.length > 0 && onPasteFile) {
			event.preventDefault();
			onPasteFile(files);
			return;
		}
		// 只收纯文本：阻止富文本 HTML 进入，保持草稿为纯文本 + chip 节点。
		const text = event.clipboardData.getData("text/plain");
		if (text) {
			event.preventDefault();
			document.execCommand("insertText", false, text);
		}
	};

	const editable = !disabled && !readOnly;
	const [minRows, maxRows] = rowRange(autoSize);
	// 缩放态收成单行：紧凑高度 56px 只够一行正文（展开态恢复 minRows）。
	useAutoRows(inputRef, scaled ? 1 : minRows, maxRows);
	const origin = loading ? <LoadingButton /> : <SendButton />;
	const suffixNode = typeof suffix === "function" ? suffix(origin, { components: COMPONENTS }) : (suffix ?? origin);
	const footerNode = typeof footer === "function" ? footer({ components: COMPONENTS }) : footer;
	const state: SenderState = {
		variant,
		value,
		disabled: !editable,
		loading,
		submitDisabled,
		clear: () => update(""),
		cancel: () => onCancel?.(),
		strings,
	};

	return (
		<SenderContext.Provider value={state}>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: 紧凑态点按展开是鼠标通道的补糖，键盘用户 Tab 进编辑区即经焦点闸门展开 */}
			<form
				ref={rootRef}
				onFocusCapture={handleFocusCapture}
				onBlurCapture={handleBlurCapture}
				onClick={(event) => {
					// 点按栏体非按钮区聚焦编辑区：紧凑态顺带经焦点闸门展开；展开态补齐
					// 编辑区 flex 拉伸外的空白死区（150px 卡内编辑器下方与工具栏间隙）。
					// Portal 的点击也会冒泡到这里，只处理栏体内的非按钮区域。
					const target = event.target;
					if (!(target instanceof Element) || !event.currentTarget.contains(target) || target.closest("button")) return;
					inputRef.current?.focus();
				}}
				onSubmit={(event) => {
					if (event.target !== event.currentTarget) return;
					event.preventDefault();
					submit();
				}}
				className={cx(senderRootClassName(variant, disabled, glow, scaled), className, classNames.root)}
			>
				{/* 缩放态收成 56px 紧凑胶囊：header（已选技能/MCP、附件区）内容会被裁切，直接不渲染 */}
				{scaled ? null : header}
				<SenderInputLayout
					variant={variant}
					scaled={scaled}
					prefix={prefix}
					suffix={suffixNode}
					classNames={classNames}
				>
					<div className="relative min-w-0 flex-1">
						{/* 内容由同步 effect 管理（DOM 是编辑态的源），React 不渲染子节点避免 diff 冲突。 */}
						{/* biome-ignore lint/a11y/useSemanticElements: 富文本编辑区（chip 节点）没有对应原生元素，textbox 是 contenteditable 的标准语义 */}
						{/* biome-ignore lint/a11y/useFocusableInteractive: contenteditable 元素原生可聚焦 */}
						<div
							ref={inputRef}
							contentEditable={editable}
							suppressContentEditableWarning
							role="textbox"
							aria-multiline="true"
							aria-label={strings.inputLabel}
							aria-disabled={editable ? undefined : "true"}
							data-placeholder={placeholderText}
							data-empty={value ? undefined : "true"}
							onInput={handleInput}
							onKeyDown={handleKeyDown}
							onKeyUp={reportSelection}
							onSelect={reportSelection}
							onMouseUp={reportSelection}
							onFocus={reportSelection}
							onPaste={handlePaste}
							spellCheck={false}
							{...inputProps}
							className={cx(
								"h-full w-full overflow-y-auto whitespace-pre-wrap break-words p-2 text-[length:var(--kit-text-heading)] leading-[var(--kit-leading-body)] text-[var(--kit-fg)] caret-[var(--kit-fg)] outline-none transition-[min-height] duration-[var(--kit-duration-scale)] ease-[var(--kit-ease-out)] disabled:cursor-not-allowed md:text-[length:var(--kit-text-body)]",
								// 占位单行：::before 内联且继承编辑器的 pre-wrap，窄宽度（缩放态胶囊）会折成两行；块级 + nowrap + 裁切隐藏超宽部分。
								"data-[empty=true]:before:block data-[empty=true]:before:truncate data-[empty=true]:before:pointer-events-none data-[empty=true]:before:content-[attr(data-placeholder)] data-[empty=true]:before:text-[var(--kit-fg-tertiary)]",
								classNames.input,
							)}
						/>
						{/* 结构化占位（设计稿 68-21663）：数组形态不设 data-placeholder（::before 不渲染），
						    由 overlay 渲染「文本 + tag 芯片」；与编辑区同字体基线，单行裁切。 */}
						{Array.isArray(placeholder) && !value ? (
							<div
								aria-hidden="true"
								className="pointer-events-none absolute inset-0 overflow-hidden whitespace-nowrap p-2 text-[length:var(--kit-text-heading)] leading-[var(--kit-leading-body)] text-[var(--kit-fg-tertiary)] md:text-[length:var(--kit-text-body)]"
							>
								{placeholder.map((segment) =>
									typeof segment === "string" ? (
										<span key={segment}>{segment}</span>
									) : (
										<span
											key={segment.tag}
											className="mx-[3px] inline-flex h-[22px] items-center rounded-[var(--kit-radius-chip)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-[7px] text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]"
										>
											{segment.tag}
										</span>
									),
								)}
							</div>
						) : null}
					</div>
				</SenderInputLayout>
				{footerNode ? (
					<div className={cx("border-t border-[var(--kit-border)] px-3 py-2", classNames.footer)}>{footerNode}</div>
				) : null}
				<SenderGlow active={glow} rootRef={rootRef} />
			</form>
		</SenderContext.Provider>
	);
});

export interface SenderHeaderProps {
	title?: ReactNode;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	closable?: boolean;
	children?: ReactNode;
	className?: string;
}

/** 输入框上方的展开面板（附件、引用等），渲染在 Sender 的边框之内。 */
export function SenderHeader({
	title,
	open = false,
	onOpenChange,
	closable = true,
	children,
	className,
}: SenderHeaderProps) {
	const strings = useKitStrings(senderStrings);
	if (!open) return null;
	return (
		<div className={cx("min-w-0 border-b border-[var(--kit-border-subtle)]", className)}>
			{title || closable ? (
				<div className="flex items-center justify-between gap-2 px-3 pt-2.5 text-[length:var(--kit-text-label)] font-medium text-[var(--kit-fg)]">
					<span>{title}</span>
					{closable ? (
						<button
							type="button"
							aria-label={strings.collapseLabel}
							onClick={() => onOpenChange?.(false)}
							className="rounded px-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)]"
						>
							✕
						</button>
					) : null}
				</div>
			) : null}
			<div className="max-h-[min(var(--kit-composer-pane-max-height),calc(var(--kit-viewport-height,100dvh)/5))] overflow-y-auto overscroll-contain p-3">
				{children}
			</div>
		</div>
	);
}

export const Sender = Object.assign(InternalSender, { Header: SenderHeader });
