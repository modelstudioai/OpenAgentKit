import { type HTMLAttributes, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useKitStrings } from "../kit-i18n/index.ts";
import promptsStrings from "./strings.ts";

export interface PromptsItemBase {
	key: string;
	icon?: ReactNode;
	label?: ReactNode;
	description?: ReactNode;
	disabled?: boolean;
}

export interface PromptsItem extends PromptsItemBase {
	/** 有子项时本项只作分组卡片，点击由子项触发 */
	children?: PromptsItemBase[];
}

export type PromptsSemantic = "root" | "title" | "list" | "item" | "itemContent" | "subList" | "subItem";

export interface PromptsProps extends Omit<HTMLAttributes<HTMLDivElement>, "title" | "onClick"> {
	items?: PromptsItem[];
	title?: ReactNode;
	onItemClick?: (info: { data: PromptsItem }) => void;
	vertical?: boolean;
	wrap?: boolean;
	fadeIn?: boolean;
	fadeInLeft?: boolean;
	classNames?: Partial<Record<PromptsSemantic, string>>;
}

function cx(...names: Array<string | false | undefined>): string {
	return names.filter(Boolean).join(" ");
}

const ITEM =
	"flex min-h-10 min-w-0 max-w-full flex-none items-start gap-3 rounded-[var(--kit-radius)] text-left text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg)] [overflow-wrap:anywhere]";
const CARD = "border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] px-4 py-3";
const INTERACTIVE =
	"cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed";
const DIMMED = "disabled:opacity-50";
const SUB_ITEM = "bg-[var(--kit-bg-subtle)] px-3 py-2 transition-colors enabled:hover:bg-[var(--kit-nav-active)]";
// 动态 class 必须字面出现在源码里 Tailwind 才会生成；超出部分沿用最后一档
const STAGGER = ["delay-0", "delay-75", "delay-150", "delay-225", "delay-300", "delay-375", "delay-450", "delay-525"];
// 翻页钮：32×32 透明圆热区浮在渐隐端，设计稿（133-22008）无边框无底色无阴影，仅细线 chevron
const NAV_BUTTON =
	"absolute top-1/2 z-10 grid size-8 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]";
// 渐隐带宽度 60px 对齐设计稿 ::after 白块；用 mask 而非色块叠加，不依赖宿主背景色
const FADE_BOTH =
	"[mask-image:linear-gradient(to_right,transparent_0,black_60px,black_calc(100%-60px),transparent_100%)]";
const FADE_PREVIOUS = "[mask-image:linear-gradient(to_right,transparent_0,black_60px)]";
const FADE_MORE = "[mask-image:linear-gradient(to_right,black_calc(100%-60px),transparent_100%)]";

function ChevronIcon({ direction }: { direction: "left" | "right" }) {
	return (
		<svg
			aria-hidden
			viewBox="0 0 12 12"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="0.82"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			{direction === "left" ? <path d="m7 3-3 3 3 3" /> : <path d="m5 3 3 3-3 3" />}
		</svg>
	);
}

function NavButton({ direction, label, onClick }: { direction: "left" | "right"; label: string; onClick: () => void }) {
	return (
		<button
			type="button"
			aria-label={label}
			className={cx(NAV_BUTTON, direction === "left" ? "left-0" : "right-0")}
			onClick={onClick}
		>
			<ChevronIcon direction={direction} />
		</button>
	);
}

function ItemBody({
	item,
	contentClassName,
	children,
}: {
	item: PromptsItemBase;
	contentClassName?: string;
	children?: ReactNode;
}) {
	return (
		<>
			{item.icon ? (
				<span aria-hidden className="flex h-5 shrink-0 items-center">
					{item.icon}
				</span>
			) : null}
			<span className={cx("flex min-w-0 flex-1 flex-col gap-1", contentClassName)}>
				{item.label ? <span className="font-medium leading-6">{item.label}</span> : null}
				{item.description ? (
					<span className="text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]">
						{item.description}
					</span>
				) : null}
				{children}
			</span>
		</>
	);
}

function ScrollerBand({
	scrollRef,
	canScrollPrevious,
	canScrollMore,
	listClassName,
	previousLabel,
	moreLabel,
	children,
}: {
	scrollRef: RefObject<HTMLDivElement | null>;
	canScrollPrevious: boolean;
	canScrollMore: boolean;
	listClassName?: string;
	previousLabel: string;
	moreLabel: string;
	children: ReactNode;
}) {
	// 渐隐三态跟随两侧翻页钮的可用性：mask 而非色块叠加，不依赖宿主背景色
	const fadeMask = canScrollPrevious ? (canScrollMore ? FADE_BOTH : FADE_PREVIOUS) : canScrollMore ? FADE_MORE : "";
	const scrollByPage = (direction: -1 | 1) => {
		const el = scrollRef.current;
		if (!el) return;
		const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
		el.scrollBy({ left: direction * el.clientWidth * 0.8, behavior });
	};
	return (
		<div className="relative min-w-0">
			<div ref={scrollRef} className={cx("flex min-w-0 gap-3 overflow-x-auto", fadeMask, listClassName)}>
				{children}
			</div>
			{canScrollPrevious ? <NavButton direction="left" label={previousLabel} onClick={() => scrollByPage(-1)} /> : null}
			{canScrollMore ? <NavButton direction="right" label={moreLabel} onClick={() => scrollByPage(1)} /> : null}
		</div>
	);
}

/** 提示集：开场引导里的示例问题/快捷入口。数据来自调用方，点击只回调，不直接发送。
 * 横滚档（非 vertical/wrap）内容溢出时两端渐隐并出现翻页钮，点击按页宽滚动。 */
export function Prompts({
	items = [],
	title,
	onItemClick,
	vertical = false,
	wrap = false,
	fadeIn = false,
	fadeInLeft = false,
	className,
	classNames = {},
	...rest
}: PromptsProps) {
	const strings = useKitStrings(promptsStrings);
	const horizontal = !vertical && !wrap;
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const [canScrollPrevious, setCanScrollPrevious] = useState(false);
	const [canScrollMore, setCanScrollMore] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 条目数变化只改 scrollWidth 不改容器 border-box，ResizeObserver 捕获不到，需随 items 重建监听
	useEffect(() => {
		const el = scrollRef.current;
		if (!horizontal || !el) return;
		const update = () => {
			setCanScrollPrevious(el.scrollLeft > 0);
			setCanScrollMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(el);
		el.addEventListener("scroll", update, { passive: true });
		return () => {
			observer.disconnect();
			el.removeEventListener("scroll", update);
		};
	}, [horizontal, items]);

	if (items.length === 0) return null;
	const motion = fadeInLeft ? "starting:-translate-x-3 starting:opacity-0" : fadeIn ? "starting:opacity-0" : "";

	const renderItem = (item: PromptsItem, index: number) => {
		// 渐入只过渡 opacity/translate：若连带背景色，错峰延迟会拖慢之后的 hover 反馈
		const transition = motion
			? cx(
					"transition-[opacity,translate] duration-300 ease-out motion-reduce:transition-none",
					motion,
					STAGGER[Math.min(index, STAGGER.length - 1)],
				)
			: "transition-colors";
		if (item.children?.length) {
			return (
				<div
					key={item.key}
					className={cx(
						ITEM,
						CARD,
						wrap && !vertical && "max-sm:w-full",
						transition,
						item.disabled && "cursor-not-allowed opacity-50",
						classNames.item,
					)}
				>
					<ItemBody item={item} contentClassName={classNames.itemContent}>
						<span className={cx("mt-2 flex flex-col gap-1.5", classNames.subList)}>
							{item.children.map((child) => (
								<button
									key={child.key}
									type="button"
									disabled={item.disabled || child.disabled}
									onClick={() => onItemClick?.({ data: child })}
									className={cx(
										ITEM,
										INTERACTIVE,
										SUB_ITEM,
										// 父卡片已整体变淡，子项不再叠加
										!item.disabled && DIMMED,
										classNames.subItem,
									)}
								>
									<ItemBody item={child} />
								</button>
							))}
						</span>
					</ItemBody>
				</div>
			);
		}
		return (
			<button
				key={item.key}
				type="button"
				disabled={item.disabled}
				onClick={() => onItemClick?.({ data: item })}
				className={cx(
					ITEM,
					CARD,
					wrap && !vertical && "max-sm:w-full",
					INTERACTIVE,
					DIMMED,
					transition,
					"enabled:hover:border-[var(--kit-border)] enabled:hover:bg-[var(--kit-bg-subtle)]",
					classNames.item,
				)}
			>
				<ItemBody item={item} contentClassName={classNames.itemContent} />
			</button>
		);
	};

	return (
		<div {...rest} className={cx("flex min-w-0 max-w-full flex-col gap-3", className, classNames.root)}>
			{title ? (
				<div className={cx("text-[length:var(--kit-text-base)] font-semibold text-[var(--kit-fg)]", classNames.title)}>
					{title}
				</div>
			) : null}
			{horizontal ? (
				<ScrollerBand
					scrollRef={scrollRef}
					canScrollPrevious={canScrollPrevious}
					canScrollMore={canScrollMore}
					listClassName={classNames.list}
					previousLabel={strings.previous}
					moreLabel={strings.more}
				>
					{items.map(renderItem)}
				</ScrollerBand>
			) : (
				<div className={cx("flex min-w-0 gap-2", vertical ? "flex-col items-start" : "flex-wrap", classNames.list)}>
					{items.map(renderItem)}
				</div>
			)}
		</div>
	);
}
