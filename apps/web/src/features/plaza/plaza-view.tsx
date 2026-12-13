import { usePlaza } from "@openagentkit/sdk/agents/hooks";
import type { PlazaCategory, PlazaEntry, PlazaView as PlazaSnapshot } from "@openagentkit/sdk/protocol";
import { CategoryTabs, EmptyState, ErrorState, PlazaCard, type PlazaTabId } from "@openagentpack/kit-chat-ui";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import plazaEmptyIcon from "../../assets/agents/agent-plaza-icon.svg";
import { useDebounced } from "../../lib/use-debounced.ts";
import { useRefreshOnFocus } from "../../lib/use-refresh-on-focus.ts";
import type { NavigateFn } from "../../lib/use-route.ts";

/** 全部网格：H5 单列，md 两列，xl 三列（AGENTS.md：同包靠断点适配，不出第二套布局）。 */
const GRID = "grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3";

/** 精选一行：md 三列、3xl（≥1920px）四列（与 infra MCP 广场列表同一断点），超出部分按断点隐藏，保证永远只有一行。 */
const FEATURE_GRID = "grid min-w-0 grid-cols-1 gap-4 md:grid-cols-3 3xl:grid-cols-4";

/** 精选最多展示的条数，与大屏列数一致。 */
const FEATURE_LIMIT = 4;

/**
 * 卡片外层承载测试锚点；`[&>div]:h-full` 让同一行的卡片等高。
 */
function CardGrid({ entries, onOpen }: { entries: PlazaEntry[]; onOpen: (slug: string) => void }) {
	if (entries.length === 0) return null;
	return (
		<div className={GRID}>
			{entries.map((entry) => (
				<div key={entry.slug} data-testid={`plaza-card-${entry.slug}`} className="h-full min-w-0 [&>div]:h-full">
					<PlazaCard entry={entry} onOpen={onOpen} />
				</div>
			))}
		</div>
	);
}

/** 首屏目录骨架：与全部网格同列的卡片占位，避免整页「加载中」。 */
function PlazaSkeleton() {
	return (
		<div className="mt-8 min-w-0" aria-busy="true" data-testid="plaza-skeleton">
			<div className={GRID}>
				{Array.from({ length: 6 }, (_, index) => (
					<div
						key={index}
						className="flex h-40 flex-col gap-3 rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] p-4"
					>
						<div className="size-10 rounded-lg bg-[var(--kit-bg-subtle)] motion-safe:animate-pulse" />
						<div className="h-4 w-1/2 rounded bg-[var(--kit-bg-subtle)] motion-safe:animate-pulse" />
						<div className="h-3 w-4/5 rounded bg-[var(--kit-bg-subtle)] motion-safe:animate-pulse" />
						<div className="mt-auto h-3 w-1/3 rounded bg-[var(--kit-bg-subtle)] motion-safe:animate-pulse" />
					</div>
				))}
			</div>
		</div>
	);
}

/**
 * 精选一行：第 4 张只在 1920px 以上出现，第 2/3 张在 md 以上出现，手机只留 1 张，
 * 断点与列数对齐后既不换行也不留半截空位；背景图按行内序号轮换。
 */
function FeatureGrid({ entries, onOpen }: { entries: PlazaEntry[]; onOpen: (slug: string) => void }) {
	if (entries.length === 0) return null;
	return (
		<div className={FEATURE_GRID}>
			{entries.map((entry, index) => (
				<div
					key={entry.slug}
					data-testid={`plaza-featured-${entry.slug}`}
					className={`min-w-0 [&>div]:h-full ${index >= 3 ? "hidden 3xl:block" : index >= 1 ? "hidden md:block" : ""}`}
				>
					<PlazaCard entry={entry} onOpen={onOpen} variant="feature" coverIndex={index} />
				</div>
			))}
		</div>
	);
}

export function PlazaSection({ title, children }: { title?: string; children: ReactNode }) {
	return (
		<section className="mt-8 min-w-0">
			{title ? <h2 className="mb-4 text-[length:var(--kit-text-heading)] font-semibold">{title}</h2> : null}
			{children}
		</section>
	);
}

/** 按 slug 列表取条目：featured 是服务端给的 slug 序，要映射回 entry 才能渲染卡片。 */
function pick(agents: PlazaEntry[], slugs: string[]): PlazaEntry[] {
	const bySlug = new Map(agents.map((entry) => [entry.slug, entry]));
	return slugs.flatMap((slug) => {
		const entry = bySlug.get(slug);
		return entry ? [entry] : [];
	});
}

function plazaCategoryName(t: TFunction<"plaza">, id: PlazaCategory): string {
	switch (id) {
		case "general":
			return t("categories.general");
		case "writing":
			return t("categories.writing");
		case "coding":
			return t("categories.coding");
		case "data":
			return t("categories.data");
		case "other":
			return t("categories.other");
	}
}

/** 结果区：loading / error / 精选一行 + 全部网格。独立成组件，早退分支才不会牵连搜索框与 tab。 */
function PlazaResults({
	view,
	loading,
	error,
	reload,
	searching,
	empty,
	featured,
	tabs,
	onOpen,
}: {
	view: PlazaSnapshot | null;
	loading: boolean;
	error: string | null;
	reload: () => void;
	searching: boolean;
	empty?: { title: string; hint: string };
	featured: PlazaEntry[];
	tabs: ReactNode;
	onOpen: (slug: string) => void;
}) {
	const { t } = useTranslation(["plaza", "common"]);
	// 已有列表时后台刷新保留卡片，避免回到窗口时整页闪成加载或错误态。
	if (error && !view)
		return (
			<div className="mt-8 min-w-0 [overflow-wrap:anywhere]">
				<ErrorState message={error} onRetry={reload} />
			</div>
		);
	if (!view) return <PlazaSkeleton />;
	return (
		<div aria-busy={loading || undefined}>
			{featured.length > 0 ? (
				<PlazaSection title={t("featured")}>
					<FeatureGrid entries={featured} onOpen={onOpen} />
				</PlazaSection>
			) : null}
			<PlazaSection title={searching ? t("searchResults") : featured.length > 0 ? t("all") : undefined}>
				<div className="mb-4 min-w-0">{tabs}</div>
				{view.agents.length > 0 ? (
					<CardGrid entries={view.agents} onOpen={onOpen} />
				) : (
					<div className="rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] py-6">
						<EmptyState
							icon={<img src={plazaEmptyIcon} alt="" aria-hidden="true" className="-mb-1 h-24 w-auto object-contain" />}
							title={empty?.title ?? t("empty")}
							hint={empty?.hint}
							classNames={{
								title:
									"text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-tertiary)]",
							}}
						/>
					</div>
				)}
			</PlazaSection>
		</div>
	);
}

/** 广场（默认首页）：搜索 + 精选一行 + 全部分类网格。 */
export function ExperiencePage({ children }: { children: ReactNode }) {
	return (
		<div className="h-full min-w-0 overflow-y-auto">
			<div className="mx-auto w-full min-w-0 max-w-6xl px-4 py-6 md:px-8 md:py-8">{children}</div>
		</div>
	);
}

export function PlazaView({
	navigate,
	title,
	description,
	actions,
	trailing,
	empty,
}: {
	navigate: NavigateFn;
	title?: string;
	description?: string;
	actions?: ReactNode;
	trailing?: ReactNode;
	empty?: { title: string; hint: string };
}) {
	const [tab, setTab] = useState<PlazaTabId>("all");
	const { t } = useTranslation("plaza");
	const [keyword, setKeyword] = useState("");
	const q = useDebounced(keyword.trim(), 250);
	const category: PlazaCategory | undefined = tab === "all" ? undefined : tab;
	const { view, loading, error, reload } = usePlaza({
		...(category ? { category } : {}),
		...(q ? { q } : {}),
	});
	useRefreshOnFocus(reload);
	/*
	 * 切分类/搜索时 SDK 会新建查询实例，view 会短暂为空：分类 tab 由 view.categories 派生，
	 * 直接吃空值会让除「全部」外的 tab 整体消失、结果区塌陷再弹回（表现为点击 tab 时页面剧烈抖动）。
	 * 这里保留上一次成功快照撑住布局，新数据到达后自然替换。
	 */
	const lastView = useRef<PlazaSnapshot | null>(null);
	if (view) lastView.current = view;
	const stableView = view ?? lastView.current;
	const localizedCategories = (stableView?.categories ?? []).map((item) => ({
		...item,
		name: plazaCategoryName(t, item.id),
	}));
	/*
	 * 精选一行固定取「首次未过滤」快照里的条目：切分类或搜索时服务端只过滤 agents，
	 * featured 仍是全局序号，用当前快照会挑不到条目。featured 为空时回落 ordering 前几条，
	 * 保证首页的精选区永远有内容（与 infra MCP 广场一致）。
	 */
	const baseAgents = useRef<PlazaEntry[]>([]);
	if (view && !category && !q) baseAgents.current = view.agents;
	const picked = pick(baseAgents.current, stableView?.featured ?? []);
	const featured = (picked.length > 0 ? picked : baseAgents.current).slice(0, FEATURE_LIMIT);

	/*
	 * CategoryTabs 也是冻结公开面、不接受 data-testid；这里按它的渲染顺序（「全部」+ categories）
	 * 给每个 tab 补 E2E 锚点，避免为了 testid 在 web 侧复制一份 tab 组件。
	 */
	const tabsRef = useRef<HTMLDivElement>(null);
	const tabIds = useMemo<PlazaTabId[]>(() => ["all", ...(stableView?.categories ?? []).map((c) => c.id)], [stableView]);
	useEffect(() => {
		const buttons = tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
		if (!buttons) return;
		tabIds.forEach((id, index) => {
			buttons[index]?.setAttribute("data-testid", `plaza-tab-${id}`);
		});
	}, [tabIds]);

	return (
		<ExperiencePage>
			<div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
				<div className="min-w-0 flex-1">
					<h1 className="text-[length:var(--kit-text-display)] font-semibold leading-snug">{title ?? t("heading")}</h1>
					{description && (
						<p className="mt-2 text-[length:var(--kit-text-label)] leading-relaxed text-[var(--kit-fg-muted)]">
							{description}
						</p>
					)}
				</div>
				<div className="relative w-full lg:w-72 lg:shrink-0">
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--kit-fg-muted)]"
					>
						<circle cx="10.5" cy="10.5" r="6.5" />
						<path strokeLinecap="round" d="m16 16 4 4" />
					</svg>
					<input
						type="search"
						value={keyword}
						onChange={(e) => setKeyword(e.target.value)}
						placeholder={t("searchPlaceholder")}
						aria-label={t("searchAria")}
						data-testid="plaza-search"
						className="min-h-11 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] py-2 pl-10 pr-3 text-[length:var(--kit-text-heading)] placeholder:text-[var(--kit-fg-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] md:text-[length:var(--kit-text-label)]"
					/>
				</div>
				{actions}
			</div>
			<PlazaResults
				view={stableView}
				loading={loading}
				error={error}
				reload={reload}
				searching={q.length > 0}
				featured={actions ? [] : featured}
				empty={q || category ? undefined : empty}
				tabs={
					<div ref={tabsRef} data-testid="plaza-tabs" className="min-w-0">
						<CategoryTabs categories={localizedCategories} active={tab} onChange={setTab} />
					</div>
				}
				onOpen={(slug) => navigate({ view: "chat", agent: slug })}
			/>
			{trailing}
		</ExperiencePage>
	);
}
