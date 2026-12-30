import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type { ChatMessage } from "@openagentkit/sdk/messages";
import { computed, defineComponent, h, onMounted, onScopeDispose, type PropType, ref, watch } from "vue";
import { resolveStrings, useKitLocale, useKitStrings } from "../kit-i18n/index.ts";
import { Message } from "../message/index.ts";
import {
	deriveAnchorTurns,
	MessageAnchorRail,
	prefersReducedMotion,
	useAnchorRailSync,
} from "../message-anchor-rail/index.ts";
import messageAnchorRailStrings from "../message-anchor-rail/strings.ts";
import type { ToolWaits } from "../process/execution-group/compact.ts";
import { ProcessingIndicator } from "../processing-indicator/index.ts";
import messageListStrings, { type MessageListStrings } from "./strings.ts";

export { type MessageListStrings, messageListStrings };

const VIRTUALIZE_THRESHOLD = 24;
const VIRTUAL_OVERSCAN = 6;
const INITIAL_WINDOW = 60;
const ROW_HEIGHT_ESTIMATE = 160;
/** 底部判定的像素容差：缩放/分数像素几何下浏览器取整可留约 ≤2px 不可达缝隙，严格 >= 会让回底按钮在真底部永远显示。 */
const BOTTOM_TOLERANCE_PX = 2;

/** 锚点启用时从第一轮起对称留白，消息列、审批提示与输入列相互对齐。 */
export function workspacePadding(anchorRail: boolean): string {
	return anchorRail ? "px-4 md:px-6 lg:px-8" : "px-4 lg:px-6";
}

/** 回底/锚点缓动时长：动效 token 冻结在 theme.css（模型体验稿 400ms），读不到时回落同值。 */
function scrollDurationMs(viewport: HTMLElement): number {
	// 生产构建会将 400ms 压缩成 .4s，rAF 使用毫秒时间戳。
	const token = window.getComputedStyle(viewport).getPropertyValue("--kit-duration-scroll").trim();
	const duration = Number.parseFloat(token) * (token.endsWith("ms") ? 1 : 1000);
	return Number.isFinite(duration) && duration > 0 ? duration : 400;
}

export interface VirtualSlice {
	start: number;
	end: number;
}

export function rowOffsets(messages: ChatMessage[], heights: Map<string, number>, gap: number): number[] {
	const offsets = new Array<number>(messages.length + 1);
	let top = 0;
	for (const [index, message] of messages.entries()) {
		offsets[index] = top;
		top += (heights.get(message.id) ?? ROW_HEIGHT_ESTIMATE) + gap;
	}
	offsets[messages.length] = top;
	return offsets;
}

export function windowSlice(offsets: readonly number[], top: number, viewportHeight: number): VirtualSlice {
	const len = offsets.length - 1;
	let low = 0;
	let high = len;
	while (low < high) {
		const mid = (low + high) >> 1;
		if ((offsets[mid + 1] ?? 0) <= top) low = mid + 1;
		else high = mid;
	}
	const start = Math.max(0, low - VIRTUAL_OVERSCAN);
	const bottom = top + viewportHeight;
	low = 0;
	high = len;
	while (low < high) {
		const mid = (low + high) >> 1;
		if ((offsets[mid] ?? 0) < bottom) low = mid + 1;
		else high = mid;
	}
	return { start, end: Math.min(len, low + VIRTUAL_OVERSCAN) };
}

/** 独立消息列表：滚动只作用于自身；用户上翻后暂停跟随，回到底部恢复。 */
export const MessageList = defineComponent({
	name: "MessageList",
	props: {
		messages: { type: Array as () => ChatMessage[], required: true },
		variant: { type: String as () => "default" | "workspace", default: "default" },
		onCopy: { type: Function as PropType<(text: string) => void | Promise<void>>, default: undefined },
		onArtifactOpen: { type: Function as PropType<(fileId: string, contentType?: string) => void>, default: undefined },
		onArtifactDownload: { type: Function as PropType<(fileId: string) => void>, default: undefined },
		autoScroll: { type: Boolean, default: true },
		className: { type: String, default: undefined },
		scrollKey: { type: [String, null] as unknown as () => string | null, default: null },
		active: { type: Boolean, default: true },
		historyCursor: { type: [String, null] as unknown as () => string | null, default: null },
		pending: { type: Boolean, default: false },
		processDisplay: { type: String as () => "detailed" | "compact", default: "detailed" },
		toolWaits: { type: Map as PropType<ToolWaits>, default: undefined },
		pendingLabel: { type: String, default: undefined },
		anchorRail: { type: Boolean, default: false },
		virtualize: { type: Boolean, default: true },
		skills: { type: Array as () => string[], default: undefined },
		/** 当前正文可识别的 MCP 服务名；用户气泡按 `@name` 输入标记还原 MCP chip（ADR-0016）。 */
		mcpServers: { type: Array as () => string[], default: undefined },
		multiAgent: { type: Object as () => ChatMultiAgent, default: undefined },
		strings: { type: Object as () => Partial<MessageListStrings>, default: undefined },
	},
	setup(props, { slots }) {
		const strings = computed(() => resolveStrings(messageListStrings, useKitLocale(), props.strings));
		const viewport = ref<HTMLElement | null>(null);
		const content = ref<HTMLDivElement | null>(null);
		const following = ref(true);
		const atBottom = ref(true);
		const heights = new Map<string, number>();
		const layout = ref<{ top: number; viewport: number; gap: number } | null>(null);
		const tick = ref(0);
		const enabled = computed(() => props.virtualize && props.messages.length > VIRTUALIZE_THRESHOLD);
		const anchorStrings = useKitStrings(messageAnchorRailStrings);
		const anchorTurns = computed(() =>
			props.anchorRail ? deriveAnchorTurns(props.messages, anchorStrings.value) : [],
		);
		let frame = 0;
		let anchorAnim = 0;
		let observer: ResizeObserver | null = null;

		// 滚动只移动可见窗口，消息、行高及间距不变时复用已有行顶偏移。
		const rowGap = computed(() => layout.value?.gap ?? 0);
		const offsetsRef = computed(() => {
			if (!enabled.value) return null;
			tick.value;
			return rowOffsets(props.messages, heights, rowGap.value);
		});
		const derived = computed(() => {
			const offsets = offsetsRef.value;
			if (!offsets) return null;
			const slice = layout.value
				? windowSlice(offsets, layout.value.top, layout.value.viewport)
				: { start: Math.max(0, props.messages.length - INITIAL_WINDOW), end: props.messages.length };
			const gap = rowGap.value;
			const topPad = slice.start > 0 ? Math.max(0, (offsets[slice.start] ?? 0) - gap) : 0;
			const bottomPad =
				slice.end < props.messages.length
					? Math.max(0, (offsets[props.messages.length] ?? 0) - (offsets[slice.end] ?? 0) - gap)
					: 0;
			return { slice, topPad, bottomPad };
		});

		const scheduleLayout = () => {
			if (frame || !enabled.value) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				const element = viewport.value;
				if (!enabled.value || !element || element.clientHeight === 0) return;
				const gap = content.value ? Number.parseFloat(getComputedStyle(content.value).rowGap) || 0 : 0;
				const { scrollTop: top, clientHeight: viewportHeight } = element;
				const previous = layout.value;
				if (previous?.top === top && previous.viewport === viewportHeight && previous.gap === gap) return;
				layout.value = { top, viewport: viewportHeight, gap };
			});
		};

		const readAtBottom = (element: HTMLElement) =>
			props.messages.length === 0
				? element.scrollTop <= 0
				: element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_TOLERANCE_PX;

		const onScroll = () => {
			if (!props.active) return;
			scheduleLayout();
			const element = viewport.value;
			if (!element) return;
			const next = readAtBottom(element);
			following.value = next;
			atBottom.value = next;
		};

		const scrollToBottom = () => {
			const element = viewport.value;
			if (!element) return;
			element.scrollTo({ top: element.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
		};

		const follow = () => {
			if (!props.active) return;
			const element = viewport.value;
			if (element && !anchorAnim) {
				if (props.autoScroll && following.value) {
					element.scrollTop = props.messages.length === 0 ? 0 : element.scrollHeight;
				}
				atBottom.value = readAtBottom(element);
			}
			scheduleLayout();
		};
		// 同一会话的新快照不能打断用户阅读历史。只有会话切换才恢复自动跟随。
		watch(
			() => props.scrollKey,
			() => {
				if (anchorAnim) cancelAnimationFrame(anchorAnim);
				anchorAnim = 0;
				heights.clear();
				layout.value = null;
				following.value = true;
				atBottom.value = true;
				tick.value += 1;
			},
		);
		watch([() => props.messages, () => props.scrollKey, () => props.active, () => props.autoScroll, enabled], follow, {
			flush: "post",
		});

		const measureDelta = (row: HTMLElement) => {
			const id = row.dataset.kitVirtualId;
			if (!id) return 0;
			const height = row.offsetHeight;
			const previous = heights.get(id) ?? ROW_HEIGHT_ESTIMATE;
			heights.set(id, height);
			return height - previous;
		};
		const measureRows = (entries: ResizeObserverEntry[]) => {
			const element = viewport.value;
			if (!enabled.value || !element) return;
			const top = element.getBoundingClientRect().top;
			let changed = false;
			let compensation = 0;
			for (const entry of entries) {
				const row = entry.target as HTMLElement;
				const delta = measureDelta(row);
				if (delta === 0) continue;
				if (row.getBoundingClientRect().bottom <= top) compensation += delta;
				changed = true;
			}
			if (compensation) element.scrollTop += compensation;
			if (changed) {
				tick.value += 1;
				scheduleLayout();
			}
		};
		// 首屏行的挂载早于列表 onMounted，按需创建观察器才能量到第一次出现的行。
		const watchRow = (element: Element) => {
			if (typeof ResizeObserver === "undefined") return;
			observer ??= new ResizeObserver(measureRows);
			observer.observe(element);
		};

		onMounted(() => {
			follow();
			if (typeof ResizeObserver === "undefined") return;
			const forward = new ResizeObserver(follow);
			if (viewport.value) forward.observe(viewport.value);
			if (content.value) forward.observe(content.value);
			onScopeDispose(() => forward.disconnect());
		});
		onScopeDispose(() => {
			observer?.disconnect();
			if (frame) cancelAnimationFrame(frame);
		});

		const { activeIndexes } = useAnchorRailSync(
			viewport,
			content,
			anchorTurns,
			computed(() => props.anchorRail),
			offsetsRef,
		);
		// 锚点跳转用自绘缓动而不用 scrollTo({ behavior: "smooth" })：原生平滑滚动一遇直接写入即被
		// 取消（贴底跟随写回、虚拟行高实测补偿都会写 scrollTop），表现为点击无反应或停在半路。
		// 期间退出跟随让 follow 与内容 RO 守卫拦下贴底写入；每帧按目标行实测位置重算终点，
		// 吸收行高实测与内容增高的并发位移。
		const jumpToAnchorTurn = (turnIndex: number) => {
			const element = viewport.value;
			const turn = anchorTurns.value[turnIndex];
			if (!element || !turn) return;
			if (anchorAnim) cancelAnimationFrame(anchorAnim);
			anchorAnim = 0;
			following.value = false;
			atBottom.value = false;
			// 虚拟行偏移从首行开始，滚动坐标还需计入阅读列的上边距。
			const paddingTop = Number.parseFloat(getComputedStyle(content.value ?? element).paddingTop) || 0;
			// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 目标定位含虚拟/非虚拟双路径，与 React 版同形
			const targetTop = (): number | null => {
				const node = viewport.value;
				if (!node) return null;
				const offsetTop = offsetsRef.value?.[turn.messageIndex];
				if (offsetTop !== undefined) {
					// 虚拟窗口：行未渲染时按前缀和估算定位，已渲染行（data-kit-virtual-id）按实测校正。
					const id = props.messages[turn.messageIndex]?.id;
					const row = id ? node.querySelector<HTMLElement>(`[data-kit-virtual-id="${CSS.escape(id)}"]`) : null;
					const top = row
						? row.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop
						: offsetTop + paddingTop;
					return Math.max(0, top - 16);
				}
				const child = content.value?.children[turn.messageIndex];
				if (!child) return null;
				return Math.max(0, child.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop - 16);
			};
			const initial = targetTop();
			if (initial === null) return;
			if (prefersReducedMotion() || typeof requestAnimationFrame === "undefined") {
				element.scrollTop = Math.min(initial, element.scrollHeight - element.clientHeight);
				return;
			}
			const from = element.scrollTop;
			const duration = scrollDurationMs(element);
			let start = 0;
			const step = (ts: number) => {
				const node = viewport.value;
				if (!node) {
					anchorAnim = 0;
					return;
				}
				if (!start) start = ts;
				const to = targetTop();
				if (to === null) {
					anchorAnim = 0;
					return;
				}
				const progress = Math.min(1, (ts - start) / duration);
				const eased = 1 - (1 - progress) ** 3;
				node.scrollTop = from + (Math.min(to, node.scrollHeight - node.clientHeight) - from) * eased;
				if (progress < 1) {
					anchorAnim = requestAnimationFrame(step);
					return;
				}
				anchorAnim = 0;
				const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
				atBottom.value = distance <= BOTTOM_TOLERANCE_PX;
				following.value = distance <= BOTTOM_TOLERANCE_PX;
			};
			anchorAnim = requestAnimationFrame(step);
		};
		onScopeDispose(() => {
			if (anchorAnim) cancelAnimationFrame(anchorAnim);
		});

		// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: 视图组合按 DOM 结构平铺，与 React 版保持同一阅读顺序
		return () => {
			const empty = props.messages.length === 0;
			const slice = derived.value;
			const rows = slice ? props.messages.slice(slice.slice.start, slice.slice.end) : props.messages;
			const rowNodes = rows.map((message) => {
				const node = h(
					Message,
					{
						key: message.id,
						message,
						variant: props.variant,
						onCopy: props.onCopy,
						onArtifactOpen: props.onArtifactOpen,
						onArtifactDownload: props.onArtifactDownload,
						skills: props.skills,
						mcpServers: props.mcpServers,
						multiAgent: props.multiAgent,
						processDisplay: props.processDisplay,
						toolWaits: message === props.messages.at(-1) ? props.toolWaits : undefined,
					},
					{
						attachment: slots.attachment,
						artifact: slots.artifact,
						"sub-agent": slots["sub-agent"],
						process: slots.process,
					},
				);
				if (!slice) return node;
				return h(
					"div",
					{
						key: message.id,
						"data-kit-virtual-id": message.id,
						onVnodeMounted: (vnode) => watchRow(vnode.el as Element),
						onVnodeUnmounted: (vnode) => observer?.unobserve(vnode.el as Element),
					},
					[node],
				);
			});
			return h("div", { class: "relative flex min-h-0 min-w-0 flex-1 flex-col" }, [
				h(
					"section",
					{
						ref: viewport,
						"aria-label": strings.value.listAriaLabel,
						class: `min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
							props.variant === "workspace" ? workspacePadding(props.anchorRail) : "p-4 pb-2"
						}${props.className ? ` ${props.className}` : ""}`,
						onScroll,
					},
					[
						h(
							"div",
							{
								ref: content,
								class: `flex min-h-full min-w-0 flex-col ${
									props.variant === "workspace"
										? "mx-auto w-full max-w-[var(--kit-chat-width)] gap-6 pt-6 pb-5"
										: "gap-1"
								}`,
							},
							[
								empty
									? slots.empty?.()
									: [
											slice && slice.slice.start > 0
												? h("div", { "aria-hidden": "true", style: { height: `${slice.topPad}px` } })
												: null,
											...rowNodes,
											slice && slice.slice.end < props.messages.length
												? h("div", { "aria-hidden": "true", style: { height: `${slice.bottomPad}px` } })
												: null,
										],
								slots.approvals
									? h("div", { class: props.variant === "workspace" ? "mb-6" : "my-2" }, [slots.approvals()])
									: null,
								props.pending
									? h(ProcessingIndicator, { role: "status", className: "my-2", label: props.pendingLabel })
									: null,
							],
						),
					],
				),
				props.anchorRail
					? h(MessageAnchorRail, {
							items: anchorTurns.value,
							activeIndexes: activeIndexes.value,
							onSelect: jumpToAnchorTurn,
						})
					: null,
				atBottom.value || empty
					? null
					: h(
							"button",
							{
								type: "button",
								"aria-label": strings.value.backToBottom,
								class:
									"absolute bottom-2 left-1/2 z-10 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg-muted)] shadow-[var(--kit-shadow)] hover:bg-[var(--kit-bg-subtle)]",
								onClick: scrollToBottom,
							},
							"↓",
						),
			]);
		};
	},
});
