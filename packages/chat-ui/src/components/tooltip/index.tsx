import {
	type CSSProperties,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useKitPortalContainer } from "../kit-portal/index.tsx";

export type TooltipSide = "top" | "bottom" | "left" | "right";

/** 气泡配色：dark 为设计稿 53-6699 的固定深色气泡；light 为浅色浮层（surface/border/fg 语义 token）。 */
export type TooltipTone = "dark" | "light";

/** 气泡与触发器的间隙、气泡距视口边缘的安全边距（px）。间隙取设计稿 53-6699 条目 tooltip 的
 * 12px：菱形凸出约 7.1px 后，箭尖仍悬在触发器前方的空隙里——面板内侧触发器（行锚点）时
 * 箭尖停在面板边框外侧，不压边框。 */
const GAP_PX = 12;
const VIEWPORT_MARGIN_PX = 8;
/** 箭头中心距气泡两端的最小内缩：留出圆角（radius-sm 9-10px）与菱形（size-2.5，旋转 45° 后
 * 沿气泡边缘方向半展幅约 7.1px），不骑到圆角上。 */
const ARROW_INSET_PX = 16;

const SIDE_TRANSFORMS: Record<TooltipSide, string> = {
	top: `translate(-50%, calc(-100% - ${GAP_PX}px))`,
	bottom: `translate(-50%, ${GAP_PX}px)`,
	left: `translate(calc(-100% - ${GAP_PX}px), -50%)`,
	right: `translate(${GAP_PX}px, -50%)`,
};

/** 离开触发器后的宽限期：指针跨过触发器与气泡之间的间隙时气泡不闪断，可移入气泡阅读或选中。 */
const HIDE_DELAY_MS = 150;

/** 触发器/锚点元素的结构化矩形；DOMRect 满足该形状。 */
type TooltipAnchorRect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

function anchorPoint(side: TooltipSide, rect: TooltipAnchorRect): { left: number; top: number } {
	switch (side) {
		case "top":
			return { left: rect.left + rect.width / 2, top: rect.top };
		case "bottom":
			return { left: rect.left + rect.width / 2, top: rect.bottom };
		case "left":
			return { left: rect.left, top: rect.top + rect.height / 2 };
		case "right":
			return { left: rect.right, top: rect.top + rect.height / 2 };
	}
}

/** 摆位解算结果：transform 相对锚点定位气泡；arrowOffset 是箭头菱形中心距气泡左缘
 * （top/bottom 方位）或上缘（left/right 方位）的距离。 */
export type TooltipPose = { transform: string; arrowOffset: number };

/** 箭头菱形的定位：相对气泡 padding 盒，-5 = 半个 10px 方块（size-2.5），旋转 45° 后菱形中心
 * 恰好落在气泡边缘线上，外半朝触发器凸出约 7.1px，内半隐入同色气泡。 */
function arrowStyle(side: TooltipSide, offset: number): CSSProperties {
	switch (side) {
		case "top":
			return { bottom: -5, left: offset - 5 };
		case "bottom":
			return { top: -5, left: offset - 5 };
		case "left":
			return { right: -5, top: offset - 5 };
		case "right":
			return { left: -5, top: offset - 5 };
	}
}

/** 气泡内层内边距（设计稿 53-6699「12px 16px 12px 20px」按方位旋转）：箭头所在边 20px 给
 * 凸入气泡的菱形让位，同轴对侧 16px，垂直轴上下 12px。 */
const CONTENT_PADDING_CLASSES: Record<TooltipSide, string> = {
	top: "px-4 pt-3 pb-5",
	bottom: "px-4 pt-5 pb-3",
	left: "py-3 pl-4 pr-5",
	right: "py-3 pl-5 pr-4",
};

/** 气泡配色：dark 深色气泡固定不随主题翻转；light 用于融入浅色面板的浮层（如会话锚点摘要），
 * 走 surface/border/fg 语义 token，跟随主题。 */
const TONE_CLASSES: Record<TooltipTone, { bubble: string; arrow: string; content: string }> = {
	dark: {
		bubble: "bg-[var(--kit-tooltip-bg)] shadow-[var(--kit-tooltip-shadow)]",
		arrow: "bg-[var(--kit-tooltip-bg)]",
		content: "text-[var(--kit-tooltip-fg)]",
	},
	light: {
		bubble: "border border-[var(--kit-border)] bg-[var(--kit-surface)] shadow-[var(--kit-shadow)]",
		arrow: "bg-[var(--kit-surface)]",
		content: "text-[var(--kit-fg)]",
	},
};

/** 单方位摆位：气泡按方位落位后夹进视口安全区，返回夹回后的绝对位置与箭头偏移。 */
function placeBubble(
	side: TooltipSide,
	anchor: { left: number; top: number },
	width: number,
	height: number,
	viewportWidth: number,
	viewportHeight: number,
): { left: number; top: number; arrowOffset: number } {
	let left: number;
	let top: number;
	switch (side) {
		case "top":
			left = anchor.left - width / 2;
			top = anchor.top - height - GAP_PX;
			break;
		case "bottom":
			left = anchor.left - width / 2;
			top = anchor.top + GAP_PX;
			break;
		case "left":
			left = anchor.left - width - GAP_PX;
			top = anchor.top - height / 2;
			break;
		case "right":
			left = anchor.left + GAP_PX;
			top = anchor.top - height / 2;
			break;
	}
	const clampedLeft = Math.min(Math.max(left, VIEWPORT_MARGIN_PX), viewportWidth - VIEWPORT_MARGIN_PX - width);
	const clampedTop = Math.min(Math.max(top, VIEWPORT_MARGIN_PX), viewportHeight - VIEWPORT_MARGIN_PX - height);
	const horizontal = side === "top" || side === "bottom";
	const crossOffset = horizontal ? anchor.left - clampedLeft : anchor.top - clampedTop;
	const crossSize = horizontal ? width : height;
	const inset = Math.min(ARROW_INSET_PX, crossSize / 2);
	const arrowOffset = Math.min(Math.max(crossOffset, inset), crossSize - inset);
	return { left: clampedLeft, top: clampedTop, arrowOffset };
}

/** 按方位解算气泡的最终位移与箭头偏移：贴边触发器（如侧栏行、锚点栏）的居中/侧摆位会把
 * 气泡推出屏幕，所以用实测尺寸整体平移进安全区；视口比气泡还窄时保住右/下缘。碰撞夹回后
 * 气泡整体挪动，箭头不再随气泡居中——arrowOffset 让箭头中心始终对准触发器中线，只夹进
 * 气泡两端直边范围（ARROW_INSET_PX），不骑到圆角上；气泡比视口还高时同样整体上移，
 * 底缘停在安全边距处，最底部内容保持可见。纯函数便于单测摆位数学。 */
export function resolveTransform(
	side: TooltipSide,
	anchor: { left: number; top: number },
	width: number,
	height: number,
	viewportWidth: number,
	viewportHeight: number,
): TooltipPose {
	const bubble = placeBubble(side, anchor, width, height, viewportWidth, viewportHeight);
	return {
		transform: `translate(${bubble.left - anchor.left}px, ${bubble.top - anchor.top}px)`,
		arrowOffset: bubble.arrowOffset,
	};
}

export type TooltipPlacement = TooltipPose & { side: TooltipSide };

const OPPOSITE_SIDE: Record<TooltipSide, TooltipSide> = { top: "bottom", bottom: "top", left: "right", right: "left" };

/** 带翻转的摆位解算：触发器贴近视口边缘时，夹回安全区会把气泡压回触发器上（预览面板头部
 * 按钮、贴底 dock 的 top 方位气泡）——气泡矩形与触发器相交即改用对侧方位重新落位；对侧
 * 同样放不下（视口比气泡还矮）时维持请求方位。transform 始终相对请求方位的锚点表达，
 * 组件的 coords 原点不随翻转改变。 */
export function resolvePlacement(
	side: TooltipSide,
	trigger: TooltipAnchorRect,
	width: number,
	height: number,
	viewportWidth: number,
	viewportHeight: number,
): TooltipPlacement {
	const origin = anchorPoint(side, trigger);
	const overlapsTrigger = (box: { left: number; top: number }) =>
		box.left < trigger.right &&
		box.left + width > trigger.left &&
		box.top < trigger.bottom &&
		box.top + height > trigger.top;
	const primary = placeBubble(side, origin, width, height, viewportWidth, viewportHeight);
	let chosen: { side: TooltipSide; left: number; top: number; arrowOffset: number } = { side, ...primary };
	if (overlapsTrigger(primary)) {
		const opposite = OPPOSITE_SIDE[side];
		const alternative = placeBubble(
			opposite,
			anchorPoint(opposite, trigger),
			width,
			height,
			viewportWidth,
			viewportHeight,
		);
		if (!overlapsTrigger(alternative)) chosen = { side: opposite, ...alternative };
	}
	return {
		side: chosen.side,
		transform: `translate(${chosen.left - origin.left}px, ${chosen.top - origin.top}px)`,
		arrowOffset: chosen.arrowOffset,
	};
}

/** 轻量 tooltip（参照 playground 的同名组件，气泡 UI 按设计稿 53-6699 深色气泡还原）：触发器内联渲染（className 透传，截断类由调用方
 * 放在这里），气泡 portal 到宿主容器（未配置 Provider 时为 body）并用 position:fixed 定位，不受滚动容器 overflow 裁剪。
 * 气泡分两层：外层壳承载定位、深色底、圆角、阴影与箭头；内层承载滚动（overflow 会裁掉负偏移的
 * 箭头，不能同层）。气泡宽度按内容解算（w-max）：fixed + width:auto 会向 left 到视口右缘的剩余
 * 空间收缩，贴边触发器（如锚点栏）会被压成几十像素窄条，所以再用 max-w 封顶；挂载后实测尺寸
 * 解算摆位与箭头（resolveTransform），贴边或视口底缘的触发器不再把气泡裁出屏幕——气泡整体
 * 平移进安全区，箭头保持对准触发器；夹回会压住触发器本身时（面板头部按钮、贴底 dock）经
 * resolvePlacement 翻转到对侧方位。overflowOnly 时仅当内容真的被截断（scrollWidth/scrollHeight
 * 超出 client 区）才显示，未溢出的文本不出提示；false 时悬停/聚焦即显示。气泡可悬停进入
 * （离开触发器有短暂宽限），页面滚动或窗口缩放时收起，避免 fixed 气泡停在过期位置；气泡自身
 * 滚动不收起，内容超过最大高度时在气泡内滚动。anchorRef 把定位锚点从触发器换到指定元素——
 * 触发器在面板内侧（如菜单行的截断描述）时，气泡会压住面板边框、箭头戳进面板；锚到行根元素
 * 后气泡浮到面板边框外侧，悬停与溢出检测仍留在触发器上。 */
export function Tooltip({
	content,
	side = "top",
	tone = "dark",
	overflowOnly = false,
	className,
	anchorRef,
	children,
}: {
	content?: ReactNode;
	/** 气泡相对触发器的方位；锚点栏这类贴边触发器用 left/right。 */
	side?: TooltipSide;
	/** 气泡配色：默认深色气泡；需要白色浮层时传 light。 */
	tone?: TooltipTone;
	/** 只在触发内容溢出被截断时显示（文字省略提示）。 */
	overflowOnly?: boolean;
	className?: string;
	/** 定位锚点元素：提供时按它解算摆位与箭头，悬停与溢出检测仍在本组件触发器上。 */
	anchorRef?: RefObject<HTMLElement | null>;
	children: ReactNode;
}) {
	const triggerRef = useRef<HTMLSpanElement>(null);
	const bubbleRef = useRef<HTMLSpanElement>(null);
	const hideTimerRef = useRef(0);
	const portalContainer = useKitPortalContainer();
	const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
	// 初始 transform/箭头是未修正的方位值；气泡挂载后按实测尺寸改写（layout effect 在绘制前完成，不闪动）。
	// side 是解算后的有效方位：碰撞翻转后箭头与内边距随对侧方位渲染。
	const [placement, setPlacement] = useState<TooltipPlacement>({
		side,
		transform: SIDE_TRANSFORMS.top,
		arrowOffset: 0,
	});

	const show = useCallback(() => {
		window.clearTimeout(hideTimerRef.current);
		const trigger = triggerRef.current;
		if (!trigger || content === null || content === undefined || content === "") return;
		if (overflowOnly && trigger.scrollWidth <= trigger.clientWidth && trigger.scrollHeight <= trigger.clientHeight)
			return;
		setPlacement({ side, transform: SIDE_TRANSFORMS[side], arrowOffset: 0 });
		setCoords(anchorPoint(side, (anchorRef?.current ?? trigger).getBoundingClientRect()));
	}, [anchorRef, content, overflowOnly, side]);

	const hide = useCallback(() => setCoords(null), []);

	// 离开触发器不立即收起：宽限期内移入气泡则取消收起。
	const scheduleHide = useCallback(() => {
		window.clearTimeout(hideTimerRef.current);
		hideTimerRef.current = window.setTimeout(hide, HIDE_DELAY_MS);
	}, [hide]);

	useEffect(() => {
		if (!coords) return;
		// 捕获所有滚动；气泡内部滚动目标在 bubble 子树里，位置仍然有效，不收起。
		const onScroll = (event: Event) => {
			if (event.target instanceof Node && bubbleRef.current?.contains(event.target)) return;
			hide();
		};
		window.addEventListener("scroll", onScroll, true);
		window.addEventListener("resize", hide);
		return () => {
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("resize", hide);
			window.clearTimeout(hideTimerRef.current);
		};
	}, [coords, hide]);

	// 碰撞检测：offsetWidth/offsetHeight 不含 transform，量到的是真实布局尺寸。
	// setPlacement 同值时 React 自动 bail，不会循环。
	useLayoutEffect(() => {
		const bubble = bubbleRef.current;
		const anchor = anchorRef?.current ?? triggerRef.current;
		if (!coords || !bubble || !anchor) return;
		setPlacement(
			resolvePlacement(
				side,
				anchor.getBoundingClientRect(),
				bubble.offsetWidth,
				bubble.offsetHeight,
				window.innerWidth,
				window.innerHeight,
			),
		);
	}, [coords, side, anchorRef]);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: 触发器本身不可交互，语义由内层内容（按钮/文本）承载；悬停与聚焦只负责显示气泡。
		<span
			ref={triggerRef}
			className={className}
			onMouseEnter={show}
			onMouseLeave={scheduleHide}
			onFocus={show}
			onBlur={scheduleHide}
		>
			{children}
			{coords
				? createPortal(
						<span
							ref={bubbleRef}
							role="tooltip"
							onMouseEnter={show}
							onMouseLeave={scheduleHide}
							className={`pointer-events-auto fixed z-[9999] w-max max-w-80 rounded-[var(--kit-radius-sm)] [animation:var(--kit-animate-overlay-in)] ${TONE_CLASSES[tone].bubble}`}
							style={{ left: coords.left, top: coords.top, transform: placement.transform }}
						>
							<span
								aria-hidden
								className={`absolute size-2.5 rotate-45 ${TONE_CLASSES[tone].arrow}`}
								style={arrowStyle(placement.side, placement.arrowOffset)}
							/>
							<span
								className={`block max-h-80 overflow-y-auto rounded-[inherit] ${CONTENT_PADDING_CLASSES[placement.side]} text-start text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] whitespace-pre-wrap break-words ${TONE_CLASSES[tone].content}`}
							>
								{content}
							</span>
						</span>,
						portalContainer ?? document.body,
					)
				: null}
		</span>
	);
}
