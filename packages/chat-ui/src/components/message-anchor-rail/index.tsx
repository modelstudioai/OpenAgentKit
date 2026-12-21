import type { ChatMessage, MessagePart } from "@openagentkit/sdk/messages";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { Tooltip } from "../tooltip/index.tsx";
import messageAnchorRailStrings, { type MessageAnchorRailStrings } from "./strings.ts";

export interface MessageAnchorItem {
	/** 回合标题：用户消息首句（折叠空白、截断）；纯附件回合回退为「附件消息」。 */
	label: string;
	/** 内容摘要：回合内助手回复的开头（无正文时为工具执行次数）；缺省时 tooltip 只显示标题。 */
	summary?: string;
}

export interface MessageAnchorTurn extends MessageAnchorItem {
	/** 回合起始用户消息在 messages 中的下标；据此定位滚动位置。 */
	messageIndex: number;
}

/** 元素内多处滚动动效共用：reduced-motion 下平滑滚动降级为瞬时。 */
export function prefersReducedMotion(): boolean {
	return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function collapseText(parts: MessagePart[]): string {
	return parts
		.filter((part): part is Extract<MessagePart, { type: "text" }> => part.type === "text")
		.map((part) => part.text)
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 回合内摘要：助手回复的开头文本；没有正文时回退为工具执行次数，纯审批/等待回合无摘要。 */
function turnSummary(
	messages: ChatMessage[],
	start: number,
	end: number,
	strings: MessageAnchorRailStrings,
): string | undefined {
	let text: string | undefined;
	let tools = 0;
	for (let index = start; index < end; index += 1) {
		const reply = messages[index];
		if (reply?.role !== "assistant") continue;
		if (!text) {
			const found = collapseText(reply.parts);
			if (found) text = found;
		}
		tools += reply.parts.filter((part) => part.type === "tool").length;
	}
	if (text) return truncate(text, 80);
	return tools > 0 ? format(strings.toolsCount, { count: tools }) : undefined;
}

/** 回合推导：每条用户消息开启一个回合；标题取该消息文本首句，摘要取回合内助手回复。 */
export function deriveAnchorTurns(
	messages: ChatMessage[],
	strings: MessageAnchorRailStrings = messageAnchorRailStrings["zh-CN"],
): MessageAnchorTurn[] {
	const turns: MessageAnchorTurn[] = [];
	for (const [messageIndex, message] of messages.entries()) {
		if (message.role !== "user") continue;
		const text = collapseText(message.parts);
		const label = text ? truncate(text, 60) : message.parts.length > 0 ? strings.attachmentMessage : strings.newTurn;
		turns.push({ messageIndex, label });
	}
	turns.forEach((turn, index) => {
		const end = turns[index + 1]?.messageIndex ?? messages.length;
		turn.summary = turnSummary(messages, turn.messageIndex + 1, end, strings);
	});
	return turns;
}

const BAR_TRANSITION =
	"transition-[width,background-color] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none";

/** 会话锚点栏：右缘一列固定间距的刻度（Qoder 形态），与内容位置无关、在会话区域垂直居中排列。
 * 悬停/键盘聚焦显示「标题 + 内容摘要」tooltip；视口内可见的回合全部常亮（一屏多条消息时
 * 多个锚点同时高亮），点击经 onSelect 交还调用方。刻度不足两个时不渲染。 */
export function MessageAnchorRail({
	items,
	activeIndex,
	activeIndexes,
	onSelect,
	className = "",
	strings: stringsOverride,
}: {
	items: readonly MessageAnchorItem[];
	/** 兼容旧用法的单一激活索引；与 activeIndexes 同时提供时以集合为准。 */
	activeIndex?: number;
	/** 视口内可见的全部回合：一屏显示多条消息时多个锚点一起高亮。 */
	activeIndexes?: readonly number[];
	onSelect?: (index: number) => void;
	className?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<MessageAnchorRailStrings>;
}) {
	const strings = resolveStrings(messageAnchorRailStrings, useKitLocale(), stringsOverride);
	const activeSet = new Set(activeIndexes ?? (activeIndex === undefined ? [] : [activeIndex]));
	if (items.length < 2) return null;
	return (
		<nav
			aria-label={strings.railAria}
			className={`pointer-events-none absolute inset-y-0 right-2 z-10 flex w-5 flex-col justify-center max-md:hidden ${className}`}
		>
			{items.map((item, index) => {
				const active = activeSet.has(index);
				return (
					<Tooltip
						key={`${index}:${item.label}`}
						side="left"
						tone="light"
						className="group pointer-events-auto relative block w-full shrink cursor-pointer"
						content={
							<span className="block">
								<span className="block font-medium">{item.label}</span>
								{item.summary ? <span className="mt-1 block text-[var(--kit-fg-muted)]">{item.summary}</span> : null}
							</span>
						}
					>
						<button
							type="button"
							aria-label={format(strings.turnAria, { index: index + 1, label: item.label })}
							aria-current={active || undefined}
							className="relative block h-3 w-full cursor-pointer border-0 bg-transparent p-0"
							onClick={() => onSelect?.(index)}
						>
							<span
								aria-hidden
								className={`absolute top-1/2 right-1.5 h-0.5 -translate-y-1/2 rounded-full ${BAR_TRANSITION} ${
									active
										? "w-3.5 bg-[var(--kit-fg)]"
										: "w-2.5 bg-[var(--kit-border)] group-hover:w-3 group-hover:bg-[var(--kit-fg-muted)] group-focus-visible:w-3 group-focus-visible:bg-[var(--kit-fg-muted)]"
								}`}
							/>
						</button>
					</Tooltip>
				);
			})}
		</nav>
	);
}

/** 当前回合：视口上沿 35% 处所在的回合（回合起点按文档顺序升序比较）；
 * 滚到底时最后一条用户消息可能仍在 35% 判定线下方（回合内容不足一屏），
 * 此时直接视为最后回合，否则锚点会停在前一回合。 */
function activeTurnIndex(
	viewport: HTMLElement,
	children: HTMLCollection | undefined,
	turns: readonly MessageAnchorTurn[],
): number {
	// scrollTop 可能有小数；scrollHeight/clientHeight 为整数，按像素取整避免误判（与 MessageList 跟随判定一致）。
	if (Math.ceil(viewport.scrollTop + viewport.clientHeight) >= viewport.scrollHeight) return turns.length - 1;
	const mid = viewport.getBoundingClientRect().top + viewport.clientHeight * 0.35;
	let current = 0;
	for (let index = 0; index < turns.length; index += 1) {
		const turn = turns[index];
		const element = turn ? children?.[turn.messageIndex] : undefined;
		if (!element) break;
		if (element.getBoundingClientRect().top > mid) break;
		current = index;
	}
	return current;
}

/** 虚拟窗口模式的当前回合：未渲染的行没有 DOM 可查，改按行顶偏移前缀和与 scrollTop 判定。 */
function activeTurnIndexFromOffsets(
	viewport: HTMLElement,
	turns: readonly MessageAnchorTurn[],
	offsets: readonly number[],
): number {
	if (Math.ceil(viewport.scrollTop + viewport.clientHeight) >= viewport.scrollHeight) return turns.length - 1;
	const line = viewport.scrollTop + viewport.clientHeight * 0.35;
	let current = 0;
	for (const [index, turn] of turns.entries()) {
		const top = offsets[turn.messageIndex];
		if (top === undefined || top > line) break;
		current = index;
	}
	return current;
}

/** 视口内可见的回合集合：当前回合（35% 判定线/贴底兜底）必选，再加上所有起点消息
 * 与视口相交的回合——一屏显示多条消息时多个锚点同时高亮。 */
function visibleTurnIndexes(
	viewport: HTMLElement,
	children: HTMLCollection | undefined,
	turns: readonly MessageAnchorTurn[],
	current: number,
): number[] {
	const viewportRect = viewport.getBoundingClientRect();
	const active = new Set<number>([current]);
	for (const [index, turn] of turns.entries()) {
		const element = children?.[turn.messageIndex];
		if (!element) continue;
		const rect = element.getBoundingClientRect();
		if (rect.top < viewportRect.bottom && rect.bottom > viewportRect.top) active.add(index);
	}
	return [...active].sort((a, b) => a - b);
}

/** 虚拟窗口模式的可见回合集合：未渲染行按行顶偏移前缀和判定与视口相交。 */
function visibleTurnIndexesFromOffsets(
	viewport: HTMLElement,
	turns: readonly MessageAnchorTurn[],
	offsets: readonly number[],
	current: number,
): number[] {
	const top = viewport.scrollTop;
	const bottom = top + viewport.clientHeight;
	const active = new Set<number>([current]);
	for (const [index, turn] of turns.entries()) {
		const start = offsets[turn.messageIndex];
		if (start === undefined) continue;
		const end = offsets[turn.messageIndex + 1] ?? viewport.scrollHeight;
		if (start < bottom && end > top) active.add(index);
	}
	return [...active].sort((a, b) => a - b);
}

function sameIndexes(a: readonly number[], b: readonly number[]): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** 锚点栏与滚动容器联动：当前回合取视口上沿 35% 处所在的回合。
 * 跳转由 MessageList 的 jumpToAnchorTurn 执行——自绘缓动必须与其滚动状态机共用锁，
 * 本 hook 只负责按 scroll/resize 同步当前回合，不直接改写 scrollTop。 */
export function useAnchorRailSync(
	viewportRef: RefObject<HTMLElement | null>,
	contentRef: RefObject<HTMLElement | null>,
	turns: readonly MessageAnchorTurn[],
	enabled: boolean,
	offsetsRef?: RefObject<number[] | null>,
): { activeIndex: number; activeIndexes: number[] } {
	const [activeIndex, setActiveIndex] = useState(0);
	const [activeIndexes, setActiveIndexes] = useState<number[]>([0]);
	const frameRef = useRef(0);

	const sync = useCallback(() => {
		if (frameRef.current) cancelAnimationFrame(frameRef.current);
		frameRef.current = requestAnimationFrame(() => {
			frameRef.current = 0;
			const viewport = viewportRef.current;
			if (!enabled || !viewport || turns.length === 0) return;
			const offsets = offsetsRef?.current;
			const current = offsets
				? activeTurnIndexFromOffsets(viewport, turns, offsets)
				: activeTurnIndex(viewport, contentRef.current?.children, turns);
			const visible = offsets
				? visibleTurnIndexesFromOffsets(viewport, turns, offsets, current)
				: visibleTurnIndexes(viewport, contentRef.current?.children, turns, current);
			setActiveIndex(current);
			setActiveIndexes((previous) => (sameIndexes(previous, visible) ? previous : visible));
		});
	}, [contentRef, enabled, offsetsRef, turns, viewportRef]);

	useEffect(() => {
		const viewport = viewportRef.current;
		if (!enabled || !viewport) return;
		sync();
		viewport.addEventListener("scroll", sync, { passive: true });
		window.addEventListener("resize", sync);
		return () => {
			viewport.removeEventListener("scroll", sync);
			window.removeEventListener("resize", sync);
			if (frameRef.current) cancelAnimationFrame(frameRef.current);
			frameRef.current = 0;
		};
	}, [enabled, sync, viewportRef]);

	return { activeIndex, activeIndexes };
}
