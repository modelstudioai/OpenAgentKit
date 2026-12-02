import { type CSSProperties, defineComponent, h, nextTick, onUnmounted, ref, Teleport, watch } from "vue";
import { useKitPortalContainer } from "../kit-portal/index.ts";

export type TooltipSide = "top" | "bottom" | "left" | "right";

const GAP_PX = 8;
const VIEWPORT_MARGIN_PX = 8;
const HIDE_DELAY_MS = 150;
/** 箭头中心距气泡两端的最小内缩：留出圆角（radius-sm 9-10px）与菱形（size-2，旋转 45° 后
 * 沿气泡边缘方向半展幅约 5.7px），不骑到圆角上。 */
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

/** 箭头菱形的定位：相对气泡 padding 盒，-5 = 1px 描边 + 半个菱形，使菱形中心恰好落在描边线上，
 * 内半被气泡底色盖住描边、外半朝触发器凸出约 5.7px。 */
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

/** 箭头贴附的气泡边缘与朝外的两条描边（旋转 45° 后对应原方块的两条边，颜色随气泡描边）。 */
const ARROW_EDGE_CLASSES: Record<TooltipSide, string> = {
	top: "border-b border-r",
	bottom: "border-t border-l",
	left: "border-t border-r",
	right: "border-b border-l",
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

/** 轻量 tooltip：触发器内联，气泡 Teleport 到宿主容器（未配置 Provider 时为 body）；离开有 150ms 宽限期，可移入气泡。
 * 气泡分两层：外层壳承载定位、描边、圆角、阴影与箭头；内层承载滚动（overflow 会裁掉负偏移的箭头，
 * 不能同层）。挂载后实测尺寸解算摆位与箭头，贴边或视口底缘的触发器不再把气泡裁出屏幕——气泡
 * 整体平移进安全区，箭头保持对准触发器。 */
export const Tooltip = defineComponent({
	name: "Tooltip",
	props: {
		side: { type: String as () => TooltipSide, default: "top" },
		overflowOnly: { type: Boolean, default: false },
		className: { type: String, default: undefined },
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
			coords.value = anchorPoint(props.side, element.getBoundingClientRect());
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
											"pointer-events-auto fixed z-[9999] w-max max-w-100 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] shadow-[var(--kit-shadow)] [animation:var(--kit-animate-overlay-in)]",
										style: {
											left: `${coords.value.left}px`,
											top: `${coords.value.top}px`,
											transform: pose.value.transform,
										},
									},
									[
										h("span", {
											ariaHidden: true,
											class: `absolute size-2 rotate-45 border border-[var(--kit-border)] bg-[var(--kit-surface)] ${ARROW_EDGE_CLASSES[props.side]}`,
											style: arrowStyle(props.side, pose.value.arrowOffset),
										}),
										h(
											"span",
											{
												class:
													"block max-h-80 overflow-y-auto rounded-[inherit] px-3 py-2 text-start text-[length:var(--kit-text-caption)] break-words text-[var(--kit-fg)]",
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
