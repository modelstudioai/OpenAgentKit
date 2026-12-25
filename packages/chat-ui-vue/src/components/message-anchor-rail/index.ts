import type { ChatMessage, MessagePart } from "@openagentkit/sdk/messages";
import { computed, defineComponent, h, nextTick, type PropType, type Ref, ref, type VNode, watch } from "vue";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { Tooltip } from "../tooltip/index.ts";
import messageAnchorRailStrings, { type MessageAnchorRailStrings } from "./strings.ts";

export { type MessageAnchorRailStrings, messageAnchorRailStrings };

export interface MessageAnchorItem {
	id?: string;
	label: string;
	summary?: string;
}

export interface MessageAnchorTurn extends MessageAnchorItem {
	messageIndex: number;
}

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

/** 回合推导：每条用户消息开启一个回合。 */
export function deriveAnchorTurns(
	messages: ChatMessage[],
	strings: MessageAnchorRailStrings = messageAnchorRailStrings["zh-CN"],
): MessageAnchorTurn[] {
	const turns: MessageAnchorTurn[] = [];
	for (const [messageIndex, message] of messages.entries()) {
		if (message.role !== "user") continue;
		const text = collapseText(message.parts);
		turns.push({
			id: message.id,
			messageIndex,
			label: text ? truncate(text, 60) : message.parts.length > 0 ? strings.attachmentMessage : strings.newTurn,
		});
	}
	turns.forEach((turn, index) => {
		turn.summary = turnSummary(
			messages,
			turn.messageIndex + 1,
			turns[index + 1]?.messageIndex ?? messages.length,
			strings,
		);
	});
	return turns;
}

const BAR_TRANSITION =
	"transition-[width,background-color] duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none";

const INITIAL_ROWS = 60;
const OVERSCAN = 6;

/** 只滚动刻度列。首屏先挂少量按钮，实测 h-3 后按真实高度保留整列的滚动范围。 */
function useAnchorWindow(count: Ref<number>, active: Ref<readonly number[]>) {
	const viewport = ref<HTMLElement | null>(null);
	const focused = ref<number>();
	const pitch = ref(0);
	const height = ref(0);
	const scrollTop = ref(0);
	const sync = () => {
		scrollTop.value = viewport.value?.scrollTop ?? 0;
	};
	const reveal = (index?: number) => {
		const node = viewport.value;
		if (!node || !pitch.value || !height.value) return;
		if (
			index !== undefined &&
			(index * pitch.value < node.scrollTop || (index + 1) * pitch.value > node.scrollTop + height.value)
		) {
			const top = (index + 0.5) * pitch.value - height.value / 2;
			node.scrollTop = Math.max(0, Math.min(top, count.value * pitch.value - height.value));
		}
		sync();
	};
	watch(
		viewport,
		(node, _, cleanup) => {
			if (!node) return;
			const measure = () => {
				const button = node.querySelector("button");
				const step = button?.getBoundingClientRect().height || button?.offsetHeight;
				if (!step || !node.clientHeight) return;
				pitch.value = step;
				height.value = node.clientHeight;
			};
			const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
			observer?.observe(node);
			window.addEventListener("resize", measure);
			measure();
			cleanup(() => {
				observer?.disconnect();
				window.removeEventListener("resize", measure);
			});
		},
		{ flush: "post" },
	);
	watch([pitch, height, count, () => active.value.at(-1)], () => reveal(active.value.at(-1)), { flush: "post" });
	const keydown = (event: KeyboardEvent, index: number) => {
		const targets: Record<string, number> = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: count.value - 1 };
		const target = targets[event.key];
		if (target === undefined) return;
		event.preventDefault();
		if (target === index || target < 0 || target >= count.value) return;
		focused.value = target;
		reveal(target);
		void nextTick(() =>
			viewport.value?.querySelector<HTMLButtonElement>(`[data-turn="${target}"]`)?.focus({ preventScroll: true }),
		);
	};

	const indexes = computed(() => {
		const step = pitch.value;
		const top = Math.max(0, Math.min(scrollTop.value, count.value * step - height.value));
		const start = step ? Math.max(0, Math.floor(top / step) - OVERSCAN) : 0;
		const end = Math.min(count.value, step ? Math.ceil((top + height.value) / step) + OVERSCAN : INITIAL_ROWS);
		const visible = Array.from({ length: end - start }, (_, i) => start + i);
		// 键盘焦点离窗时保留这一个按钮，不把中间数千行一起挂载。
		const focus = focused.value;
		if (focus !== undefined && focus < count.value) {
			if (focus < start) visible.unshift(focus);
			if (focus >= end) visible.push(focus);
		}
		return visible;
	});
	const render = (items: readonly MessageAnchorItem[], row: (item: MessageAnchorItem, index: number) => VNode) => {
		const step = pitch.value;
		return h(
			"div",
			{
				class: "relative",
				style: step ? { height: `${count.value * step}px` } : undefined,
			},
			indexes.value.map((index) => {
				const item = items[index]!;
				return h(
					"div",
					{
						key: item.id ?? `${index}:${item.label}`,
						class: step ? "absolute inset-x-0" : undefined,
						style: step ? { top: `${index * step}px` } : undefined,
					},
					[row(item, index)],
				);
			}),
		);
	};
	return { viewport, sync, focused, keydown, render };
}

/** 会话锚点栏：右缘刻度，悬停/聚焦显示「标题 + 摘要」，点击交给 onSelect。 */
export const MessageAnchorRail = defineComponent({
	name: "MessageAnchorRail",
	props: {
		items: { type: Array as () => readonly MessageAnchorItem[], required: true },
		/** 兼容旧用法的单一激活索引；与 activeIndexes 同时提供时以集合为准。 */
		activeIndex: { type: Number, default: undefined },
		/** 视口内可见的全部回合：一屏显示多条消息时多个锚点一起高亮。 */
		activeIndexes: { type: Array as PropType<readonly number[]>, default: undefined },
		onSelect: { type: Function as PropType<(index: number) => void>, default: undefined },
		className: { type: String, default: "" },
		strings: { type: Object as () => Partial<MessageAnchorRailStrings>, default: undefined },
	},
	setup(props) {
		const strings = computed(() => resolveStrings(messageAnchorRailStrings, useKitLocale(), props.strings));
		const activeIndexes = computed(
			() => props.activeIndexes ?? (props.activeIndex === undefined ? [] : [props.activeIndex]),
		);
		const activeSet = computed(() => new Set(activeIndexes.value));
		const rail = useAnchorWindow(
			computed(() => props.items.length),
			activeIndexes,
		);
		return () => {
			if (props.items.length < 2) return null;
			return h(
				"nav",
				{
					"aria-label": strings.value.railAria,
					class: `pointer-events-none absolute inset-y-0 right-1 lg:right-2 z-10 flex w-5 flex-col justify-center max-md:hidden ${props.className}`,
				},
				[
					h(
						"div",
						{
							ref: rail.viewport,
							class:
								"pointer-events-auto min-h-0 max-h-[50%] overflow-y-auto overscroll-contain [overflow-anchor:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
							onScroll: rail.sync,
						},
						[
							rail.render(props.items, (item, index) => {
								const active = activeSet.value.has(index);
								return h(
									Tooltip,
									{ side: "left", className: "group pointer-events-auto relative block w-full shrink cursor-pointer" },
									{
										default: () =>
											h(
												"button",
												{
													type: "button",
													"aria-label": format(strings.value.turnAria, { index: index + 1, label: item.label }),
													"aria-current": active || undefined,
													"data-turn": index,
													onFocus: () => (rail.focused.value = index),
													onBlur: () => (rail.focused.value = undefined),
													onKeydown: (event: KeyboardEvent) => rail.keydown(event, index),
													class: "relative block h-3 w-full cursor-pointer border-0 bg-transparent p-0",
													onClick: () => props.onSelect?.(index),
												},
												[
													h("span", {
														"aria-hidden": "true",
														class: `absolute top-1/2 right-1.5 h-0.5 -translate-y-1/2 rounded-full ${BAR_TRANSITION} ${
															active
																? "w-3.5 bg-[var(--kit-fg)]"
																: "w-2.5 bg-[var(--kit-border)] group-hover:w-3 group-hover:bg-[var(--kit-fg-muted)] group-focus-visible:w-3 group-focus-visible:bg-[var(--kit-fg-muted)]"
														}`,
													}),
												],
											),
										content: () =>
											h("span", { class: "block" }, [
												h("span", { class: "block font-medium" }, item.label),
												item.summary
													? h("span", { class: "mt-1 block text-[var(--kit-fg-muted)]" }, item.summary)
													: null,
											]),
									},
								);
							}),
						],
					),
				],
			);
		};
	},
});

function activeTurnIndex(
	viewport: HTMLElement,
	children: HTMLCollection | undefined,
	turns: readonly MessageAnchorTurn[],
): number {
	if (Math.ceil(viewport.scrollTop + viewport.clientHeight) >= viewport.scrollHeight) return turns.length - 1;
	const mid = viewport.getBoundingClientRect().top + viewport.clientHeight * 0.35;
	let current = 0;
	for (let index = 0; index < turns.length; index += 1) {
		const element = turns[index] ? children?.[turns[index]!.messageIndex] : undefined;
		if (!element) break;
		if (element.getBoundingClientRect().top > mid) break;
		current = index;
	}
	return current;
}

/** 回合起点已按消息位置排序，虚拟模式仅查找首个相交回合及其后的可见段。 */
function turnAtOffset(line: number, turns: readonly MessageAnchorTurn[], offsets: readonly number[]): number {
	let low = 0;
	let high = turns.length;
	while (low < high) {
		const mid = (low + high) >> 1;
		const top = offsets[turns[mid]!.messageIndex];
		if (top === undefined || top > line) high = mid;
		else low = mid + 1;
	}
	return Math.max(0, low - 1);
}

function activeTurnIndexFromOffsets(
	viewport: HTMLElement,
	turns: readonly MessageAnchorTurn[],
	offsets: readonly number[],
): number {
	if (Math.ceil(viewport.scrollTop + viewport.clientHeight) >= viewport.scrollHeight) return turns.length - 1;
	return turnAtOffset(viewport.scrollTop + viewport.clientHeight * 0.35, turns, offsets);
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
	for (let index = turnAtOffset(top, turns, offsets); index < turns.length; index++) {
		const turn = turns[index]!;
		const start = offsets[turn.messageIndex];
		if (start === undefined || start >= bottom) break;
		const end = offsets[turn.messageIndex + 1] ?? viewport.scrollHeight;
		if (end > top) active.add(index);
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
	viewport: Ref<HTMLElement | null>,
	content: Ref<HTMLElement | null>,
	turns: Ref<readonly MessageAnchorTurn[]>,
	enabled: Ref<boolean>,
	offsets?: Ref<number[] | null>,
) {
	const activeIndex = ref(0);
	const activeIndexes = ref<number[]>([0]);
	let frame = 0;
	const sync = () => {
		if (frame) cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => {
			frame = 0;
			const element = viewport.value;
			if (!enabled.value || !element || turns.value.length === 0) return;
			const list = offsets?.value;
			const current = list
				? activeTurnIndexFromOffsets(element, turns.value, list)
				: activeTurnIndex(element, content.value?.children, turns.value);
			const visible = list
				? visibleTurnIndexesFromOffsets(element, turns.value, list, current)
				: visibleTurnIndexes(element, content.value?.children, turns.value, current);
			activeIndex.value = current;
			if (!sameIndexes(activeIndexes.value, visible)) activeIndexes.value = visible;
		});
	};
	watch(
		[viewport, enabled],
		([element, show], _, cleanup) => {
			if (!show || !element) return;
			sync();
			element.addEventListener("scroll", sync, { passive: true });
			window.addEventListener("resize", sync);
			cleanup(() => {
				element.removeEventListener("scroll", sync);
				window.removeEventListener("resize", sync);
				if (frame) cancelAnimationFrame(frame);
				frame = 0;
			});
		},
		{ immediate: true },
	);
	watch(
		() => turns.value.length,
		() => {
			if (enabled.value) sync();
		},
		{ flush: "post" },
	);
	return { activeIndex, activeIndexes };
}
