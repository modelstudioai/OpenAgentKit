import * as Dialog from "@radix-ui/react-dialog";
import { type ReactNode, useEffect, useId, useState } from "react";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { useKitPortalContainer } from "../kit-portal/index.tsx";
import { ProcessSpinner } from "../process/step/index.tsx";
import { ErrorState } from "../states/index.ts";
import sessionSearchStrings, { type SessionSearchStrings } from "./strings.ts";

export interface SessionSearchItem {
	/** 会话稳定 id：既是选回调用方的定位键，也参与行内标记的 DOM id。 */
	id: string;
	title: string;
	/** 次要信息（如归属智能体展示名）；缺省不渲染该列。 */
	meta?: string;
	/** 右侧时间文案，由调用方按业务时区格式化。 */
	date?: string;
}

export interface SessionSearchDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** 受控查询词：输入框变更逐字符回传，检索节奏（防抖、取消）归调用方。 */
	query: string;
	onQueryChange: (value: string) => void;
	items: SessionSearchItem[];
	loading?: boolean;
	loadingMore?: boolean;
	hasMore?: boolean;
	error?: string | null;
	onRetry?: () => void;
	onLoadMore?: () => void;
	/** 确认选择（Enter 或点击行）：本组件先自行关闭弹窗，再回传选中项。 */
	onSelect: (item: SessionSearchItem) => void;
	/** 无结果时的自定义内容（如带插图的空态）；缺省渲染 strings.empty 文案。 */
	emptyContent?: ReactNode;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<SessionSearchStrings>;
}

const KBD_CLASS =
	"flex h-6 items-center rounded-[var(--kit-radius-chip)] bg-[var(--kit-nav-active)] px-2 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)]";
const HINT_CLASS =
	"text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]";
const STATUS_CLASS = "px-3 py-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]";

/** 搜索弹窗（设计稿 252:29829）：遮罩 + 24px 圆角白卡，检索框、kbd 提示与 44px 结果行；
 * 键盘走 combobox/listbox 约定（↑↓ 移动、Enter 打开），焦点常驻输入框经 activedescendant 标注。 */
export function SessionSearchDialog({
	open,
	onOpenChange,
	query,
	onQueryChange,
	items,
	loading,
	loadingMore,
	hasMore,
	error,
	onRetry,
	onLoadMore,
	onSelect,
	emptyContent,
	strings: stringsOverride,
}: SessionSearchDialogProps) {
	const strings = resolveStrings(sessionSearchStrings, useKitLocale(), stringsOverride);
	const portalContainer = useKitPortalContainer();
	const listId = useId();
	const [active, setActive] = useState(0);
	const index = items.length === 0 ? -1 : Math.min(active, items.length - 1);
	const activeItem = index >= 0 ? items[index] : undefined;
	const activeId = activeItem ? `${listId}-opt-${activeItem.id}` : undefined;
	// open/query 是重置触发器，效果体本身不读取它们。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 选中新查询即回第一行，属有意依赖
	useEffect(() => {
		setActive(0);
	}, [open, query]);
	useEffect(() => {
		if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
	}, [activeId]);
	// 检索中用覆层 loading 盖在列表上，不再渲染「正在搜索…」文案行，也不清空列表；
	// 自定义空态接管后，空占位期间保持空态展示，结果回来再替换成列表。
	const showEmptyState =
		!error && !loadingMore && items.length === 0 && (emptyContent ? true : !loading && query.trim().length > 0);
	const choose = (item: SessionSearchItem) => {
		onSelect(item);
		onOpenChange(false);
	};
	const moveActive = (step: number) => {
		if (items.length > 0) setActive((index + step) % items.length);
	};
	const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return;
		event.preventDefault();
		if (event.key === "Enter") {
			if (activeItem) choose(activeItem);
			return;
		}
		moveActive(event.key === "ArrowDown" ? 1 : items.length - 1);
	};
	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			<Dialog.Portal container={portalContainer ?? undefined}>
				{/* 卡片必须嵌进 Overlay（网格居中 + 盖在遮罩上）：做成兄弟节点会被 fixed z-50 的遮罩压住。 */}
				<Dialog.Overlay className="fixed inset-0 z-50 grid place-items-center bg-[var(--kit-overlay)] p-4 backdrop-blur-sm [animation:var(--kit-animate-overlay-in)]">
					<Dialog.Content
						aria-describedby={undefined}
						data-testid="session-search-dialog"
						className="flex max-h-[min(696px,85vh)] w-full max-w-[720px] flex-col gap-4 overflow-hidden rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-5 py-4 text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] [animation:var(--kit-animate-dialog-in)]"
					>
						<Dialog.Title className="sr-only">{strings.title}</Dialog.Title>
						<div className="flex h-10 shrink-0 items-center gap-2 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none">
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								className="size-4 shrink-0 text-[var(--kit-fg-muted)]"
							>
								<circle cx="10.5" cy="10.5" r="6.5" />
								<path strokeLinecap="round" d="m16 16 4 4" />
							</svg>
							<input
								data-testid="session-search-input"
								role="combobox"
								type="text"
								value={query}
								onChange={(event) => onQueryChange(event.target.value)}
								onKeyDown={handleKeyDown}
								placeholder={strings.searchPlaceholder}
								aria-label={strings.searchPlaceholder}
								aria-expanded="true"
								aria-autocomplete="list"
								aria-controls={listId}
								aria-activedescendant={activeId}
								className="h-full min-w-0 flex-1 border-none bg-transparent text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] outline-none placeholder:text-[var(--kit-fg-muted)]"
							/>
						</div>
						<div className="flex min-h-0 flex-1 flex-col gap-2">
							<div className="flex h-7 shrink-0 items-center justify-between px-3">
								<span className="text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium">
									{strings.allTasks}
								</span>
								<span className="flex items-center gap-2">
									<kbd className={KBD_CLASS}>
										<svg
											aria-hidden="true"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											strokeWidth="1.5"
											className="size-3"
										>
											<path d="m18 15-6-6-6 6" strokeLinecap="round" strokeLinejoin="round" />
										</svg>
									</kbd>
									<kbd className={KBD_CLASS}>
										<svg
											aria-hidden="true"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											strokeWidth="1.5"
											className="size-3"
										>
											<path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
										</svg>
									</kbd>
									<span className={HINT_CLASS}>{strings.selectHint}</span>
									<kbd className={KBD_CLASS}>Enter</kbd>
									<span className={HINT_CLASS}>{strings.openHint}</span>
									<span className={HINT_CLASS}>{format(strings.count, { count: items.length })}</span>
								</span>
							</div>
							<div className="relative flex min-h-0 flex-1 flex-col">
								<div
									id={listId}
									role="listbox"
									aria-label={strings.listAria}
									data-testid="session-search-list"
									className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
								>
									{items.map((item, i) => (
										<button
											key={item.id}
											type="button"
											tabIndex={-1}
											id={`${listId}-opt-${item.id}`}
											role="option"
											aria-selected={i === index}
											data-testid="session-search-item"
											onClick={() => choose(item)}
											// 悬停即选中（command palette 约定）：高亮跟随指针，行退出焦点链（tabIndex -1）。
											onMouseMove={() => setActive(i)}
											className={`flex h-11 w-full cursor-pointer items-center gap-4 rounded-[var(--kit-radius-panel)] px-3 text-left ${
												i === index ? "bg-[var(--kit-nav-active)] shadow-[inset_0_0_0_1px_var(--kit-border)]" : ""
											}`}
										>
											<span className="min-w-0 flex-1 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)]">
												{item.title}
											</span>
											{/* 工作目录列约占行宽一半（设计稿 656px 行内约 330px），超出截断。 */}
											{item.meta ? <span className={`max-w-[50%] truncate ${HINT_CLASS}`}>{item.meta}</span> : null}
											{item.date ? <span className={`shrink-0 tabular-nums ${HINT_CLASS}`}>{item.date}</span> : null}
										</button>
									))}
									{error ? (
										<div className="pt-2">
											<ErrorState message={error} onRetry={onRetry} />
										</div>
									) : null}
									{!error && loadingMore ? (
										<p role="status" className={STATUS_CLASS}>
											{strings.loadingMore}
										</p>
									) : null}
									{showEmptyState ? (emptyContent ?? <p className={STATUS_CLASS}>{strings.empty}</p>) : null}
									{hasMore && !error && !loading && !loadingMore && items.length > 0 ? (
										<button
											type="button"
											data-testid="session-search-load-more"
											onClick={() => onLoadMore?.()}
											className="flex w-full cursor-pointer items-center justify-center rounded-[var(--kit-radius-sm)] px-2 py-2 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-wait disabled:opacity-50"
										>
											{strings.loadMore}
										</button>
									) : null}
								</div>
								{loading ? (
									<div
										role="status"
										aria-label={strings.loading}
										data-testid="session-search-loading"
										className="absolute inset-0 z-10 grid place-items-center rounded-[var(--kit-radius-sm)] bg-[color-mix(in_srgb,var(--kit-surface)_70%,transparent)] backdrop-blur-[1px]"
									>
										<ProcessSpinner className="size-5 text-[var(--kit-fg-muted)]" />
									</div>
								) : null}
							</div>
						</div>
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
