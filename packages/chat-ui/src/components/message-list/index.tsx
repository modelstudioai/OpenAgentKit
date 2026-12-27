import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type { ChatMessage } from "@openagentkit/sdk/messages";
import {
	Fragment,
	forwardRef,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ActionsFeedbackValue } from "../actions/index.tsx";
import { ArrowDownIcon } from "../icons/index.tsx";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { Message, type MessageProps } from "../message/index.tsx";
import {
	deriveAnchorTurns,
	MessageAnchorRail,
	type MessageAnchorTurn,
	prefersReducedMotion,
	useAnchorRailSync,
} from "../message-anchor-rail/index.tsx";
import messageAnchorRailStrings from "../message-anchor-rail/strings.ts";
import type { ToolWaits } from "../process/execution-group/compact.ts";
import { SubAgentCard } from "../process/sub-agent-card/index.tsx";
import { ProcessingIndicator } from "../processing-indicator/index.tsx";
import messageListStrings, { type MessageListStrings } from "./strings.ts";
import { MeasuredRow, useVirtualMessages, type VirtualRowsState } from "./virtual.tsx";

export { rowOffsets, windowSlice } from "./virtual.tsx";

/** 锚点启用时从第一轮起对称留白，消息列和输入列不会因回合数变化横移。 */
export function workspacePadding(anchorRail: boolean): string {
	return anchorRail ? "px-4 md:px-6 lg:px-8" : "px-4 lg:px-6";
}

function historyHeight(content: HTMLElement | null) {
	const header = content?.querySelector<HTMLElement>("[data-kit-history]");
	return header?.nextElementSibling
		? header.nextElementSibling.getBoundingClientRect().top - header.getBoundingClientRect().top
		: 0;
}

function prependOffset(content: HTMLElement | null, index: number, offsets: readonly number[] | null) {
	if (index <= 0) return 0;
	if (offsets) return offsets[index] ?? 0;
	const first = content?.firstElementChild;
	const anchor = content?.children[index];
	return anchor && first ? anchor.getBoundingClientRect().top - first.getBoundingClientRect().top : 0;
}

interface ListLayout {
	firstId: string | undefined;
	height: number;
	headerHeight: number;
	historyCursor?: string | null;
}

function historyShift(
	previous: ListLayout,
	oldFirst: number,
	content: HTMLElement | null,
	offsets: readonly number[] | null,
	height: number,
) {
	const shift = prependOffset(content, oldFirst, offsets);
	return shift > 0 ? shift - previous.headerHeight : height - previous.height;
}

function followMessageContent(viewport: HTMLElement, isEmpty: boolean) {
	viewport.scrollTop = isEmpty ? 0 : viewport.scrollHeight;
}

/** 回到底部缓动时长：动效 token 冻结在 theme.css（模型体验稿 400ms），读不到时回落同值。 */
function scrollDurationMs(viewport: HTMLElement): number {
	// 生产构建会将 400ms 压缩成 .4s，rAF 使用毫秒时间戳。
	const token = window.getComputedStyle(viewport).getPropertyValue("--kit-duration-scroll").trim();
	const duration = Number.parseFloat(token) * (token.endsWith("ms") ? 1 : 1000);
	return Number.isFinite(duration) && duration > 0 ? duration : 400;
}

function cancelScrollAnimation(frame: RefObject<number>) {
	if (frame.current) cancelAnimationFrame(frame.current);
	frame.current = 0;
}

const EMPTY_ANCHOR_TURNS: MessageAnchorTurn[] = [];

/** 贴死判定的像素容差：跟随恢复与几何缝共用同一公式。 */
const BOTTOM_TOLERANCE_PX = 2;
/** 回底按钮显隐阈值（模型体验稿 SCALE_OFF_THRESHOLD）：距底超过即显示，20px 容差内视为贴底。 */
const BACK_BUTTON_THRESHOLD_PX = 20;
/** 缩放态触发阈值（模型体验稿 SCALE_ON_THRESHOLD）：用户离底超过 200px 时输入 dock 进入缩放态。 */
const SCALE_ON_THRESHOLD_PX = 200;
/** 缩放态切换锁（模型体验稿 SCALE_TOGGLE_LOCK_MS）：刚切过态的 500ms 内不再反向切换，阈值附近防抖。 */
const SCALE_TOGGLE_LOCK_MS = 500;

/** 分窗模式的行渲染：行外包测量容器（行高实测回写缓存），窗口外以 spacer 占位撑起滚动几何。
 * 非分窗路径与整体渲染逐字节一致（Fragment 不产生额外 DOM），既有结构断言不受影响。 */
function MessageRows({
	messages,
	processDisplay,
	toolWaits,
	virtual,
	variant,
	onArtifactDownload,
	onArtifactOpen,
	onCopy,
	multiAgent,
	skills,
	mcpServers,
	historyHeader,
	renderMessageContent,
	renderMessageHeader,
	onRegenerate,
	messageFeedback,
	onFeedbackChange,
}: {
	messages: ChatMessage[];
	virtual: VirtualRowsState;
	processDisplay?: "detailed" | "compact";
	toolWaits?: ToolWaits;
	variant: MessageProps["variant"];
	onArtifactDownload?: (fileId: string) => void;
	onArtifactOpen?: (fileId: string, contentType?: string) => void;
	onCopy?: (text: string) => void | Promise<void>;
	multiAgent?: ChatMultiAgent;
	skills?: string[];
	mcpServers?: string[];
	renderMessageHeader?: (message: ChatMessage) => ReactNode;
	/** 第一行内的历史加载入口，随首行一起测量，不改变锚点索引。 */
	historyHeader?: ReactNode;
	renderMessageContent?: MessageProps["renderMessageContent"];
	onRegenerate?: (message: ChatMessage) => void;
	messageFeedback?: (message: ChatMessage) => ActionsFeedbackValue;
	onFeedbackChange?: (message: ChatMessage, value: ActionsFeedbackValue) => void;
}) {
	const { enabled, slice, topPad, bottomPad, measureRow } = virtual;
	const rows = slice ? messages.slice(slice.start, slice.end) : messages;
	return (
		<>
			{enabled && slice && slice.start > 0 ? <div aria-hidden="true" style={{ height: topPad }} /> : null}
			{rows.map((message) => {
				const content = (
					<Message
						message={message}
						processDisplay={processDisplay}
						toolWaits={message === messages.at(-1) ? toolWaits : undefined}
						variant={variant}
						onArtifactDownload={onArtifactDownload}
						onArtifactOpen={onArtifactOpen}
						onCopy={onCopy}
						multiAgent={multiAgent}
						skills={skills}
						mcpServers={mcpServers}
						header={renderMessageHeader?.(message)}
						renderMessageContent={renderMessageContent}
						onRegenerate={onRegenerate ? () => onRegenerate(message) : undefined}
						feedback={messageFeedback?.(message)}
						onFeedbackChange={onFeedbackChange ? (value) => onFeedbackChange(message, value) : undefined}
					/>
				);
				const row =
					historyHeader && message.id === messages[0]?.id ? (
						<div className="flex min-w-0 flex-col gap-4">
							<div data-kit-history="">{historyHeader}</div>
							{content}
						</div>
					) : (
						content
					);
				if (!slice) return <Fragment key={message.id}>{row}</Fragment>;
				return (
					<MeasuredRow key={message.id} id={message.id} measureRow={measureRow}>
						{row}
					</MeasuredRow>
				);
			})}
			{enabled && slice && slice.end < messages.length ? (
				<div aria-hidden="true" style={{ height: bottomPad }} />
			) : null}
		</>
	);
}

/** 收集消息流中已有 thread_created 分片（sub-agent 卡）的线程 id。 */
function collectShardThreadIds(messages: ChatMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const message of messages)
		for (const part of message.parts) if (part.type === "sub-agent") ids.add(part.threadId);
	return ids;
}

/**
 * 消息流末尾的多 Agent 尾部区：仅由线程列表摘要发现的线程（消息流没有 thread_created
 * 分片）在此补卡获得入口，否则其历史不可达；分片到达后按 id 去重回原位。无缺失时渲染 null。
 */
function MultiAgentTail({
	messages,
	multiAgent,
	onArtifactDownload,
	onArtifactOpen,
	strings,
}: {
	messages: ChatMessage[];
	multiAgent?: ChatMultiAgent;
	onArtifactDownload?: (fileId: string) => void;
	onArtifactOpen?: (fileId: string, contentType?: string) => void;
	strings: MessageListStrings;
}) {
	if (!multiAgent?.threads.length) return null;
	const shardThreadIds = collectShardThreadIds(messages);
	const threads = multiAgent.threads.filter((thread) => !shardThreadIds.has(thread.id));
	if (threads.length === 0) return null;
	return (
		<div>
			<p className="border-t border-dashed border-[var(--kit-border)] pt-3 text-center text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
				{strings.threadIntro}
			</p>
			{threads.map((thread) => (
				<SubAgentCard
					key={thread.id}
					threadId={thread.id}
					multiAgent={multiAgent}
					onArtifactDownload={onArtifactDownload}
					onArtifactOpen={onArtifactOpen}
				/>
			))}
		</div>
	);
}

/** 离底浮现的回到底部按钮；隐藏时不可交互、不占焦点，透明度/位移用 token 过渡。 */
function BackToBottomButton({
	hidden,
	onClick,
	strings,
}: {
	hidden: boolean;
	onClick: () => void;
	strings: MessageListStrings;
}) {
	return (
		<button
			type="button"
			aria-label={strings.backToBottom}
			tabIndex={hidden ? -1 : 0}
			onClick={onClick}
			className={`absolute bottom-2 left-1/2 z-10 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg-muted)] shadow-[var(--kit-shadow)] transition-[opacity,translate,scale,visibility] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] active:scale-90 motion-reduce:transition-none ${
				hidden ? "pointer-events-none invisible scale-90 translate-y-1 opacity-0" : ""
			}`}
		>
			<ArrowDownIcon className="size-4" />
		</button>
	);
}

/** 命令式句柄：供输入 dock 等外部组合触发回底与高度变化补偿。 */
export interface MessageListRef {
	/** 平滑回到底部（同回底按钮：缓动 + 退出输入缩放态）。 */
	scrollToBottom: () => void;
	/** 定位到当前审批区开头，不改变外部页面滚动位置。 */
	scrollToApprovals: () => void;
	/** dock 高度变化补偿（模型体验稿同款）：贴底时改为跟底，离底时按高度差反向补偿
	 *  scrollTop 保持阅读位置；补偿标记的同步 scroll 事件不参与缩放态切换。 */
	dockResized: (delta: number) => void;
}

function monotonicNow(): number {
	return typeof performance !== "undefined" ? performance.now() : Date.now();
}

interface MessageListProps {
	processDisplay?: "detailed" | "compact";
	toolWaits?: ToolWaits;
	messages: ChatMessage[];
	/** workspace 将消息居中限制在阅读列内，并使用工作区消息样式。 */
	variant?: MessageProps["variant"];
	onArtifactDownload?: (fileId: string) => void;
	onArtifactOpen?: (fileId: string, contentType?: string) => void;
	onCopy?: (text: string) => void | Promise<void>;
	empty?: ReactNode;
	/** 默认跟随新消息与流式内容；false 时由调用方或用户控制滚动。 */
	autoScroll?: boolean;
	className?: string;
	/** 逻辑会话标识变化时重新跟随到底部；不影响同一会话中上翻历史。 */
	scrollKey?: string | null;
	/** 隐藏的线程保持挂载时暂停滚动副作用，再次显示后恢复原来的阅读位置。 */
	active?: boolean;
	/** 加载更早一页成功后变化的游标；即使同一 Turn 内消息被合并，也能保留阅读锚点。 */
	historyCursor?: string | null;
	/** 回合执行中但助手尚未返回首帧：在列表末尾常驻「生成中…」指示，避免空白等待。 */
	pending?: boolean;
	/** 覆盖 pending 指示文案（如发送请求在途时的「发送中…」）；省略用「生成中…」。 */
	pendingLabel?: string;
	/** 当前待审批卡：内嵌到列表末尾（当前回合的位置），存在时由调用方抑制 pending 指示。 */
	approvals?: ReactNode;
	/** 在列表右缘显示回合锚点栏（Qoder 形态）；每条用户消息是一个回合。 */
	anchorRail?: boolean;
	firstTurnNumber?: number;
	/** 子 Agent 卡（thread_created 分片）的实时状态源；省略时不渲染。 */
	multiAgent?: ChatMultiAgent;
	/** 长列表分窗渲染开关；false 时无论消息数都整体渲染（窄面板嵌入等特殊场景）。 */
	virtualize?: boolean;
	/** 当前 Agent 已绑定技能名；用户气泡正文按协议 token 原位穿插还原技能 chip（ADR-0016）。 */
	skills?: string[];
	/** 当前正文可识别的 MCP 服务名；用户气泡按 `@name` 输入标记原位穿插还原 MCP chip（ADR-0016）。 */
	mcpServers?: string[];
	/** 助手消息头部（模型体验稿：头像 + 名称 + 时间）；省略时助手操作行回落显示时间。 */
	renderMessageHeader?: (message: ChatMessage) => ReactNode;
	/** 第一行内的历史加载入口，随首行一起测量，不改变锚点索引。 */
	historyHeader?: ReactNode;
	renderMessageContent?: MessageProps["renderMessageContent"];
	/** 重新生成回调；提供时助手操作条出现重新生成按钮（模型体验稿渐进入口）。 */
	onRegenerate?: (message: ChatMessage) => void;
	/** 反馈当前值（受控）；配合 onFeedbackChange 使用。 */
	messageFeedback?: (message: ChatMessage) => ActionsFeedbackValue;
	/** 反馈变更回调；提供时助手操作条出现赞/踩（模型体验稿渐进入口），重复点击取消。 */
	onFeedbackChange?: (message: ChatMessage, value: ActionsFeedbackValue) => void;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<MessageListStrings>;
	/** 内置回底浮层按钮开关：输入 dock 把按钮挪到 dock 顶行时传 false（Chat workspace 接线）。 */
	scrollBottomButton?: boolean;
	/** 滚动区尾部模糊淡出层开关：输入 dock 用白色压尾渐变替代时传 false（Chat workspace 接线）。 */
	tailFade?: boolean;
	/** 贴底状态变化（20px 容差，模型体验稿同款）；供 dock 回底按钮显隐。 */
	onAtBottomChange?: (atBottom: boolean) => void;
	/** 缩放态请求变化：距底 ≥200px 置真、回到底部/贴底恢复置假（模型体验稿 scaleOnBlur 状态机）。 */
	onScaleOnBlurChange?: (scaleOnBlur: boolean) => void;
}

/** 独立消息列表：滚动只作用于自身，用户上翻历史后暂停跟随，回到底部恢复。 */
export const MessageList = forwardRef<MessageListRef, MessageListProps>(function MessageList(
	{
		messages,
		variant = "default",
		onArtifactDownload,
		onArtifactOpen,
		onCopy,
		empty,
		autoScroll = true,
		className,
		scrollKey,
		active = true,
		historyCursor,
		processDisplay,
		toolWaits,
		pending = false,
		pendingLabel,
		approvals,
		anchorRail = false,
		firstTurnNumber,
		multiAgent,
		virtualize = true,
		skills,
		mcpServers,
		historyHeader,
		renderMessageContent,
		renderMessageHeader,
		onRegenerate,
		messageFeedback,
		onFeedbackChange,
		scrollBottomButton = true,
		tailFade = true,
		onAtBottomChange,
		onScaleOnBlurChange,
		strings: stringsOverride,
	}: MessageListProps,
	ref,
) {
	const locale = useKitLocale();
	const strings = resolveStrings(messageListStrings, locale, stringsOverride);
	const isEmpty = messages.length === 0;
	const viewportRef = useRef<HTMLElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const approvalsRef = useRef<HTMLDivElement>(null);
	const followingRef = useRef(true);
	// 程序滚动最后写入的 scrollTop：区分「程序滚动」与「用户上滑」，缓动中间帧据此豁免判定。
	const autoScrollTopRef = useRef(0);
	// 回底缓动的 rAF 句柄；非 0 即「程序正在滚动」，期间瞬时贴底与按钮重显都被抑制。
	const scrollAnimRef = useRef(0);
	// 回到底部按钮的显示条件：距底超过 20px（模型体验稿阈值），与跟随判定（贴死 2px）分离。
	const [atBottom, setAtBottom] = useState(true);
	const atBottomRef = useRef(true);
	// dock 高度补偿（缩放态切换/附件面板开合）正在改写 scrollTop：同步 scroll 事件不当作用户滚动。
	const compensatingRef = useRef(false);
	// 输入 dock 缩放态请求：距底 ≥200px 置真、贴底恢复置假（模型体验稿 scaleOnBlur 状态机）。
	const [scaleOnBlur, setScaleOnBlur] = useState(false);
	const lastScaleToggleAtRef = useRef(0);
	const scaleTogglingLocked = () => monotonicNow() - lastScaleToggleAtRef.current < SCALE_TOGGLE_LOCK_MS;
	const atBottomChangeRef = useRef(onAtBottomChange);
	atBottomChangeRef.current = onAtBottomChange;
	const scaleChangeRef = useRef(onScaleOnBlurChange);
	scaleChangeRef.current = onScaleOnBlurChange;
	const updateAtBottom = useCallback((next: boolean) => {
		if (next === atBottomRef.current) return;
		atBottomRef.current = next;
		setAtBottom(next);
		atBottomChangeRef.current?.(next);
	}, []);
	const syncAtBottom = useCallback(
		(viewport: HTMLElement) => {
			if (scrollAnimRef.current) return;
			updateAtBottom(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= BACK_BUTTON_THRESHOLD_PX);
		},
		[updateAtBottom],
	);
	// 缩放态只随用户滚动与显式回底切换；置值即盖锁时间戳，阈值附近 500ms 内不反向切换。
	const applyScale = useCallback((next: boolean) => {
		setScaleOnBlur((previous) => {
			if (previous === next) return previous;
			lastScaleToggleAtRef.current = monotonicNow();
			return next;
		});
	}, []);
	useEffect(() => {
		scaleChangeRef.current?.(scaleOnBlur);
	}, [scaleOnBlur]);
	const anchorTurns = useMemo(
		() => (anchorRail ? deriveAnchorTurns(messages, messageAnchorRailStrings[locale]) : EMPTY_ANCHOR_TURNS),
		[anchorRail, messages, locale],
	);
	const hasAnchors = anchorTurns.length >= 2;
	const virtual = useVirtualMessages({ messages, viewportRef, contentRef, scrollAnimRef, scrollKey, virtualize });
	const { activeIndexes: activeAnchors } = useAnchorRailSync(
		viewportRef,
		contentRef,
		anchorTurns,
		hasAnchors,
		virtual.offsetsRef,
	);
	// 锚点跳转用自绘缓动而不用 scrollTo({ behavior: "smooth" })：原生平滑滚动一遇直接写入即被
	// 取消——贴底点击会被跟随贴底写回（表现为「点击没反应」），途中穿越缩放阈值会被 dock
	// 补偿写入截停（表现为停在半路）。与回底缓动共用 scrollAnimRef：缓动期间瞬时贴底被守卫
	// 拦下、scroll 事件按缓动中间帧处理；每帧按目标行实测位置重算终点，吸收 dock 缩放、
	// 流式增量与虚拟行高实测的并发位移。
	const jumpToAnchorTurn = useCallback(
		(turnIndex: number) => {
			const viewport = viewportRef.current;
			const turn = anchorTurns[turnIndex];
			if (!viewport || !turn) return;
			cancelScrollAnimation(scrollAnimRef);
			followingRef.current = false;
			updateAtBottom(false);
			// 虚拟行偏移从首行开始，滚动坐标还需计入阅读列的上边距。
			const paddingTop = Number.parseFloat(getComputedStyle(contentRef.current ?? viewport).paddingTop) || 0;
			const targetTop = (): number | null => {
				const offsets = virtual.offsetsRef.current;
				const offsetTop = offsets?.[turn.messageIndex];
				if (offsetTop !== undefined) {
					// 虚拟窗口：行未渲染时按前缀和估算定位，已渲染行（data-kit-virtual-id）按实测校正。
					const id = messages[turn.messageIndex]?.id;
					const row = id ? viewport.querySelector<HTMLElement>(`[data-kit-virtual-id="${CSS.escape(id)}"]`) : null;
					const top = row
						? row.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop
						: offsetTop + paddingTop;
					return Math.max(0, top - 16);
				}
				const element = contentRef.current?.children[turn.messageIndex];
				if (!element) return null;
				return Math.max(
					0,
					element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop - 16,
				);
			};
			if (prefersReducedMotion() || typeof requestAnimationFrame === "undefined") {
				const to = targetTop();
				if (to !== null) {
					viewport.scrollTop = Math.min(to, viewport.scrollHeight - viewport.clientHeight);
					autoScrollTopRef.current = viewport.scrollTop;
				}
				return;
			}
			// 跳向历史时同步收起输入框，让缓动的实测终点吸收高度变化，避免落地后再偏移一截。
			const initial = targetTop();
			if (initial === null) return;
			applyScale(viewport.scrollHeight - viewport.clientHeight - initial >= SCALE_ON_THRESHOLD_PX);
			const from = viewport.scrollTop;
			const duration = scrollDurationMs(viewport);
			let start = 0;
			// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 缓动帧内联终点重算与落点状态机，与 scrollToBottom 同形
			const step = (ts: number) => {
				const node = viewportRef.current;
				if (!node) {
					scrollAnimRef.current = 0;
					return;
				}
				if (!start) start = ts;
				const to = targetTop();
				if (to === null) {
					scrollAnimRef.current = 0;
					return;
				}
				const progress = Math.min(1, (ts - start) / duration);
				const eased = 1 - (1 - progress) ** 3;
				node.scrollTop = from + (Math.min(to, node.scrollHeight - node.clientHeight) - from) * eased;
				autoScrollTopRef.current = node.scrollTop;
				if (progress < 1) {
					scrollAnimRef.current = requestAnimationFrame(step);
					return;
				}
				scrollAnimRef.current = 0;
				// 落点若贴底恢复跟随与贴底态；离底超过缩放阈值则补上缩放态（缓动写入都是程序滚动，
				// onScroll 不会代为切换）。
				const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
				updateAtBottom(distance <= BACK_BUTTON_THRESHOLD_PX);
				if (distance <= BOTTOM_TOLERANCE_PX) {
					followingRef.current = true;
					applyScale(false);
				} else if (distance >= SCALE_ON_THRESHOLD_PX) {
					applyScale(true);
				}
			};
			scrollAnimRef.current = requestAnimationFrame(step);
		},
		[anchorTurns, applyScale, messages, updateAtBottom, virtual.offsetsRef],
	);
	// 流式追加走瞬时贴底（加动画会持续抖动）；缓动进行中不做瞬时贴底——动画每帧都在写
	// scrollTop，瞬时赋值会被下一帧写回半路，表现为回弹抖动；途中新增的高度由缓动自己吸收。
	const followBottom = useCallback(() => {
		const viewport = viewportRef.current;
		if (!viewport || scrollAnimRef.current) return;
		followMessageContent(viewport, isEmpty);
		autoScrollTopRef.current = viewport.scrollTop;
		// 跟随即贴底：会话切换/内容追加的自动跟随顺带退出缩放态。
		setScaleOnBlur(false);
	}, [isEmpty]);
	const previousScrollKeyRef = useRef(scrollKey);
	const previousLayoutRef = useRef<ListLayout | null>(null);
	// 每次渲染后处理消息内容变化，不使用 scrollIntoView，避免牵动外层页面。
	useLayoutEffect(() => {
		if (!active) return;
		const scrollKeyChanged = scrollKey !== previousScrollKeyRef.current;
		previousScrollKeyRef.current = scrollKey;
		const viewport = viewportRef.current;
		if (!viewport) return;
		const previous = previousLayoutRef.current;
		if (scrollKeyChanged || (previous?.firstId === undefined) !== isEmpty) {
			cancelScrollAnimation(scrollAnimRef);
			followingRef.current = true;
		}
		// 开场内容从顶部阅读；首条消息出现后恢复跟随到底部。
		const oldFirst = messages.findIndex((message) => message.id === previous?.firstId);
		const historyPrepended = !isEmpty && (historyCursor !== previous?.historyCursor || oldFirst > 0);
		const content = contentRef.current;
		const headerHeight = historyHeight(content);
		previousLayoutRef.current = {
			firstId: messages[0]?.id,
			height: viewport.scrollHeight,
			historyCursor,
			headerHeight,
		};
		if (autoScroll && followingRef.current) {
			followBottom();
			return;
		}
		if (previous && historyPrepended && !scrollKeyChanged) {
			// 翻页可能与尾部回复同时到达，只补偿原首条消息之前增加的高度。未挂载的行使用分窗偏移。
			viewport.scrollTop += historyShift(
				previous,
				oldFirst,
				content,
				virtual.offsetsRef.current,
				viewport.scrollHeight,
			);
			autoScrollTopRef.current = viewport.scrollTop;
			virtual.handleScroll();
		}
		// 暂停时内容仍可能增长，按钮显隐要跟随实际距底，阅读位置保持原样。
		syncAtBottom(viewport);
	});

	// 卸载时停掉缓动帧，避免回调摸到已卸载的节点。
	useEffect(() => () => cancelScrollAnimation(scrollAnimRef), []);

	useEffect(() => {
		const viewport = viewportRef.current;
		const content = contentRef.current;
		if (!active || !viewport || !content || typeof ResizeObserver === "undefined") return;
		// 图片加载、内容换行与窗口缩放也可能改变高度，不一定触发 React 渲染。
		const observer = new ResizeObserver(() => {
			if (autoScroll && followingRef.current) followBottom();
			else syncAtBottom(viewport);
		});
		observer.observe(content);
		observer.observe(viewport);
		return () => observer.disconnect();
	}, [active, autoScroll, followBottom, syncAtBottom]);

	// 缓动自绘而不用 scrollTo({ behavior: "smooth" })：原生平滑滚动的目标位置在起点就定死，
	// 而这期间代码块/图片可能继续撑高底部，目标算不准会停在半路；自绘每帧重算底部，
	// 把这些高度变化吸收进同一段位移（模型体验稿同款 400ms ease-out cubic）。
	// 显式回底（按钮/句柄）先退出缩放态：输入框弹出与滚动缓动同时起步，两段位移合成一段；
	// 若留到滚动落地后再弹，dock 展开会把内容再顶上去一截，观感是「到底了又被卡一下」。
	const scrollToBottom = useCallback(() => {
		const viewport = viewportRef.current;
		if (!viewport) return;
		cancelScrollAnimation(scrollAnimRef);
		followingRef.current = true;
		setScaleOnBlur(false);
		if (prefersReducedMotion() || isEmpty || typeof requestAnimationFrame === "undefined") {
			followMessageContent(viewport, isEmpty);
			autoScrollTopRef.current = viewport.scrollTop;
			updateAtBottom(true);
			return;
		}
		const from = viewport.scrollTop;
		const duration = scrollDurationMs(viewport);
		let start = 0;
		const step = (ts: number) => {
			const node = viewportRef.current;
			if (!node) {
				scrollAnimRef.current = 0;
				return;
			}
			if (!start) start = ts;
			const progress = Math.min(1, (ts - start) / duration);
			const eased = 1 - (1 - progress) ** 3;
			const to = node.scrollHeight - node.clientHeight;
			node.scrollTop = from + (to - from) * eased;
			autoScrollTopRef.current = node.scrollTop;
			if (progress < 1) {
				scrollAnimRef.current = requestAnimationFrame(step);
				return;
			}
			scrollAnimRef.current = 0;
			node.scrollTop = node.scrollHeight;
			autoScrollTopRef.current = node.scrollTop;
			updateAtBottom(true);
		};
		scrollAnimRef.current = requestAnimationFrame(step);
	}, [isEmpty, updateAtBottom]);

	// dock 高度变化补偿（模型体验稿同款）：贴底时改跟底；离底时按高度差反向补偿 scrollTop
	// 保持阅读位置——比硬跳到底部柔和，缩放态切换/附件面板开合都不会引起可见跳动。
	const dockResized = useCallback(
		(delta: number) => {
			const viewport = viewportRef.current;
			if (!viewport || delta === 0 || scrollAnimRef.current) return;
			if (followingRef.current) {
				followBottom();
				return;
			}
			// 补偿会同步触发 scroll：先打标再写 scrollTop，避免被当成用户滚动去切缩放态；
			// autoScrollTop 放在赋值之后，用浏览器钳位后的真实值。
			compensatingRef.current = true;
			viewport.scrollTop += delta;
			autoScrollTopRef.current = viewport.scrollTop;
			if (typeof requestAnimationFrame === "undefined") {
				compensatingRef.current = false;
				return;
			}
			requestAnimationFrame(() => {
				compensatingRef.current = false;
			});
		},
		[followBottom],
	);
	const scrollToApprovals = useCallback(() => {
		const viewport = viewportRef.current;
		const target = approvalsRef.current;
		if (!viewport || !target) return;
		cancelScrollAnimation(scrollAnimRef);
		viewport.scrollTop += target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 16;
		autoScrollTopRef.current = viewport.scrollTop;
		followingRef.current = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2;
		syncAtBottom(viewport);
		target.focus({ preventScroll: true });
	}, [syncAtBottom]);
	useImperativeHandle(ref, () => ({ scrollToBottom, scrollToApprovals, dockResized }), [
		scrollToBottom,
		scrollToApprovals,
		dockResized,
	]);

	return (
		<div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
			<section
				ref={viewportRef}
				aria-label={strings.listAriaLabel}
				className={`min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${variant === "workspace" ? workspacePadding(anchorRail) : "p-4 pb-2"}${className ? ` ${className}` : ""}`}
				// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 滚动状态机单事件内完成判定，拆散会丢锁序
				onScroll={(event) => {
					if (!active) return;
					virtual.handleScroll();
					const viewport = event.currentTarget;
					const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
					// 缓动中间帧还在半路时不据它重显按钮（表现为「点了回底按钮又冒出来」）；只允许到底时隐藏。
					if (!scrollAnimRef.current || distanceFromBottom <= BACK_BUTTON_THRESHOLD_PX) {
						updateAtBottom(distanceFromBottom <= BACK_BUTTON_THRESHOLD_PX);
					}
					// 缓动中间帧不参与「用户上滑」判定，否则缓动会把自己判成上滑而中断（稿同款 20px 门槛）。
					if (scrollAnimRef.current) return;
					// dock 高度补偿与自动跟随写入的 scrollTop 都算程序滚动：距底会瞬时穿越阈值，
					// 这类事件要先于缩放态判定排除，否则会在阈值附近来回抖动。
					const isProgrammatic =
						compensatingRef.current || Math.abs(viewport.scrollTop - autoScrollTopRef.current) <= 1;
					if (distanceFromBottom <= BACK_BUTTON_THRESHOLD_PX) {
						// 20px 容差内触控板的上滑头几个增量常落在容差内：只有「非用户上滑」或已贴死 2px
						// 才恢复跟随，否则下一段流式增量会把视口拽回底部、和滚轮抢位置。
						const scrolledUp = viewport.scrollTop < autoScrollTopRef.current - 1;
						followingRef.current = !scrolledUp || distanceFromBottom <= BOTTOM_TOLERANCE_PX;
						// 贴底恢复退出缩放态；程序滚动事件不参与，避免补偿路径误触发。
						if (!isProgrammatic && !scaleTogglingLocked()) applyScale(false);
						return;
					}
					if (isProgrammatic) return;
					// 用户主动离底立即停止跟随：流式期间每个增量都会瞬时贴底，若继续跟随会和滚轮抢位置。
					followingRef.current = false;
					// 用户离底超过 200px 进入缩放态（500ms 切换锁防阈值附近抖动）。
					if (distanceFromBottom >= SCALE_ON_THRESHOLD_PX && !scaleTogglingLocked()) applyScale(true);
				}}
			>
				<div
					ref={contentRef}
					className={`flex min-h-full min-w-0 flex-col ${variant === "workspace" ? `mx-auto w-full max-w-[var(--kit-chat-width)] gap-6 pt-6 pb-[var(--kit-dock-clearance)]` : "gap-1"}`}
				>
					{messages.length === 0 ? (
						empty
					) : (
						<MessageRows
							key={scrollKey}
							messages={messages}
							virtual={virtual}
							processDisplay={processDisplay}
							toolWaits={toolWaits}
							variant={variant}
							onArtifactDownload={onArtifactDownload}
							onArtifactOpen={onArtifactOpen}
							onCopy={onCopy}
							multiAgent={multiAgent}
							skills={skills}
							mcpServers={mcpServers}
							renderMessageHeader={renderMessageHeader}
							renderMessageContent={renderMessageContent}
							historyHeader={historyHeader}
							onRegenerate={onRegenerate}
							messageFeedback={messageFeedback}
							onFeedbackChange={onFeedbackChange}
						/>
					)}
					<MultiAgentTail
						messages={messages}
						multiAgent={multiAgent}
						onArtifactDownload={onArtifactDownload}
						onArtifactOpen={onArtifactOpen}
						strings={strings}
					/>
					{/* 底部淡出层会压进内容约一行：审批卡与生成指示必须整体清晰，加净空离开渐变区。 */}
					{approvals ? (
						<div ref={approvalsRef} tabIndex={-1} className={variant === "workspace" ? "mb-6" : "my-2"}>
							{approvals}
						</div>
					) : null}
					{pending ? (
						<ProcessingIndicator className={variant === "workspace" ? "mb-6" : "my-2"} label={pendingLabel} />
					) : null}
				</div>
			</section>
			{variant === "workspace" && tailFade ? (
				// 消息滚出视口的底边由清晰渐入模糊：mask 让最大模糊只出现在贴边处、向上渐进消失，
				// 叠加向背景色的渐隐；渐变压进内容约一行，最新内容常驻半隐，滚动即完整复现。
				// 输入 dock（模型体验稿）以白色压尾渐变替代时传 tailFade={false} 关闭。
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-t from-[var(--kit-bg)] via-[var(--kit-bg)]/60 to-transparent backdrop-blur-[var(--kit-blur-overlay)] [mask-image:linear-gradient(to_top,black,transparent)]"
				/>
			) : null}
			{hasAnchors ? (
				<MessageAnchorRail
					firstTurnNumber={firstTurnNumber}
					items={anchorTurns}
					activeIndexes={activeAnchors}
					onSelect={jumpToAnchorTurn}
				/>
			) : null}
			{scrollBottomButton ? (
				<BackToBottomButton hidden={isEmpty || atBottom} onClick={scrollToBottom} strings={strings} />
			) : null}
		</div>
	);
});
