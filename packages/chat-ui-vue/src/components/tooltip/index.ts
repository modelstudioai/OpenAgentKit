import { type CSSProperties, defineComponent, h, nextTick, onUnmounted, type PropType, ref, Teleport, watch } from "vue";
import { useKitPortalContainer } from "../kit-portal/index.ts";

export type TooltipSide = "top" | "bottom" | "left" | "right";

const GAP_PX = 12;
const VIEWPORT_MARGIN_PX = 8;
const HIDE_DELAY_MS = 150;
/** 箭头中心距气泡两端的最小内缩：留出圆角（radius-sm 9-10px）与菱形（size-2.5，旋转 45° 后
 * 沿气泡边缘方向半展幅约 7.1px），不骑到圆角上。 */
const ARROW_INSET_PX = 16;

const SIDE_TRANSFORMS: Record<TooltipSide, string> = {
	top: `translate(-50%, calc(-100% - ${GAP_PX}px))`,
	bottom: `translate(-50%, ${GAP_PX}px)`,
	left: `translate(calc(-100% - ${GAP_PX}px), -50%)`,
	right: `translate(${GAP_PX}px, -50%)`,
};

function anchorPoint(side: TooltipSide, rect: DOMRect): { left: number; top: number } {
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

/** 按方位解算气泡位移与箭头偏移：贴边触发器的居中/侧摆位会把气泡推出屏幕，用实测尺寸整体
 * 平移进安全区；视口比气泡还窄时保住右/下缘。碰撞夹回后气泡整体挪动，箭头不再随气泡居中——
 * arrowOffset 让箭头中心始终对准触发器中线，只夹进气泡两端直边范围；气泡比视口还高时同样
 * 整体上移，底缘停在安全边距处，最底部内容保持可见。纯函数便于单测摆位数学。 */
export function resolveTransform(
	side: TooltipSide,
	anchor: { left: number; top: number },
	width: number,
	height: number,
	viewportWidth: number,
	viewportHeight: number,
): TooltipPose {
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
	return {
		transform: `translate(${clampedLeft - anchor.left}px, ${clampedTop - anchor.top}px)`,
		arrowOffset,
	};
}

/** 轻量 tooltip：触发器内联，气泡 Teleport 到宿主容器（未配置 Provider 时为 body）；气泡 UI 按设计稿
 * 53-6699 深色气泡还原，不随主题翻转，箭头为同色旋转方块。离开触发器有 150ms 宽限期，可移入气泡。
 * 气泡分两层：外层壳承载定位、深色底、圆角、阴影与箭头；内层承载滚动（overflow 会裁掉负偏移的箭头，
 * 不能同层）。挂载后实测尺寸解算摆位与箭头，贴边或视口底缘的触发器不再把气泡裁出屏幕——气泡
 * 整体平移进安全区，箭头保持对准触发器。anchorRef 把定位锚点从触发器换到指定元素——触发器在
 * 面板内侧（如菜单行的截断描述）时，气泡会压住面板边框、箭头戳进面板；锚到行根元素后气泡浮到
 * 面板边框外侧，悬停与溢出检测仍留在触发器上。 */
export const Tooltip = defineComponent({
	name: "Tooltip",
	props: {
		side: { type: String as () => TooltipSide, default: "top" },
		overflowOnly: { type: Boolean, default: false },
		className: { type: String, default: undefined },
		/** 定位锚点元素（Vue ref 或 { value } 形状）：提供时按它解算摆位与箭头，悬停与溢出检测仍在触发器上。 */
		anchorRef: { type: Object as PropType<{ value: HTMLElement | null }>, default: undefined },
	},
	setup(props, { slots }) {
		const trigger = ref<HTMLSpanElement | null>(null);
		const bubble = ref<HTMLSpanElement | null>(null);
		const coords = ref<{ left: number; top: number } | null>(null);
		const pose = ref<TooltipPose>({ transform: SIDE_TRANSFORMS.top, arrowOffset: 0 });
		let hideTimer: number | undefined;
		let removeScroll = () => undefined;

		const show = () => {
			window.clearTimeout(hideTimer);
			const element = trigger.value;
			if (!element || !slots.content) return;
			if (
				props.overflowOnly &&
				element.scrollWidth <= element.clientWidth &&
				element.scrollHeight <= element.clientHeight
			)
				return;
			pose.value = { transform: SIDE_TRANSFORMS[props.side], arrowOffset: 0 };
			const anchor = props.anchorRef?.value ?? element;
			coords.value = anchorPoint(props.side, anchor.getBoundingClientRect());
		};
		const hide = () => {
			coords.value = null;
		};
		const scheduleHide = () => {
			window.clearTimeout(hideTimer);
			hideTimer = window.setTimeout(hide, HIDE_DELAY_MS);
		};

		watch(coords, async (value) => {
			removeScroll();
			removeScroll = () => undefined;
			if (!value) return;
			const onScroll = (event: Event) => {
				if (event.target instanceof Node && bubble.value?.contains(event.target)) return;
				hide();
			};
			const onResize = () => hide();
			window.addEventListener("scroll", onScroll, true);
			window.addEventListener("resize", onResize);
			removeScroll = () => {
				window.removeEventListener("scroll", onScroll, true);
				window.removeEventListener("resize", onResize);
			};
			await nextTick();
			const element = bubble.value;
			if (!element) return;
			pose.value = resolveTransform(
				props.side,
				value,
				element.offsetWidth,
				element.offsetHeight,
				window.innerWidth,
				window.innerHeight,
			);
		});
		onUnmounted(() => {
			window.clearTimeout(hideTimer);
			removeScroll();
		});

		return () =>
			h(
				"span",
				{
					ref: trigger,
					class: props.className,
					onMouseenter: show,
					onMouseleave: scheduleHide,
					onFocusin: show,
					onFocusout: scheduleHide,
				},
				[
					slots.default?.(),
					coords.value
						? h(Teleport, { to: useKitPortalContainer() ?? "body" }, [
								h(
									"span",
									{
										ref: bubble,
										role: "tooltip",
										onMouseenter: show,
										onMouseleave: scheduleHide,
										class:
											"pointer-events-auto fixed z-[9999] w-max max-w-80 rounded-[var(--kit-radius-sm)] bg-[var(--kit-tooltip-bg)] shadow-[var(--kit-tooltip-shadow)] [animation:var(--kit-animate-overlay-in)]",
										style: {
											left: `${coords.value.left}px`,
											top: `${coords.value.top}px`,
											transform: pose.value.transform,
										},
									},
									[
										h("span", {
											ariaHidden: true,
											class: "absolute size-2.5 rotate-45 bg-[var(--kit-tooltip-bg)]",
											style: arrowStyle(props.side, pose.value.arrowOffset),
										}),
										h(
											"span",
											{
												class: `block max-h-80 overflow-y-auto rounded-[inherit] ${CONTENT_PADDING_CLASSES[props.side]} text-start text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] whitespace-pre-wrap break-words text-[var(--kit-tooltip-fg)]`,
											},
											slots.content?.(),
										),
									],
								),
							])
						: null,
				],
			);
	},
});
