import type { MemberUsageLimitView, UsageLimitMetricState } from "@openagentkit/sdk/protocol";
import { ErrorState, MeterBar } from "@openagentpack/kit-chat-ui";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { formatBeijingTime, usageCalendar } from "../../lib/beijing-time.ts";
import { formatExactTokenCount, formatTokenCount } from "../../lib/format-token-count.ts";
import { useRefreshOnFocus } from "../../lib/use-refresh-on-focus.ts";
import { activityRange, CardShell, HeatLegend, YearHeatmap } from "./year-heatmap.tsx";

const numberText = (value: number, unit: string) =>
	unit === "Token" ? formatTokenCount(value) : value.toLocaleString("zh-CN", { maximumFractionDigits: 3 });
const tokenTitle = (value: number | null, unit: string) =>
	unit === "Token" && value !== null ? `${formatExactTokenCount(value)} Token` : undefined;

/** 单指标限额内容：日/月周期分别展示服务端状态、已用量、上限和剩余。 */
function LimitMetric({
	metric,
	title,
	unit,
	period,
	hint,
}: {
	metric: UsageLimitMetricState;
	title: string;
	unit: string;
	period: "day" | "month";
	hint?: string;
}) {
	const { t } = useTranslation("usage");
	const provisional = metric.provisional_seconds ?? 0;
	const unknownTime = metric.incomplete && metric.used === 0;
	const remaining = metric.remaining === null || unknownTime ? null : Math.max(0, metric.remaining);
	const remainingText = () => {
		if (metric.limit === null) return t("unlimited");
		if (remaining === null) return t("member.remainingPending");
		const amount = numberText(remaining, unit);
		return metric.incomplete || provisional > 0 ? t("member.remainingEstimate", { amount }) : `${amount} ${unit}`;
	};
	const status = {
		ok: t("member.statusOk"),
		exceeded: t("member.statusExceeded"),
		unavailable: t("member.statusUnavailable"),
	}[metric.status];
	const statusClass = {
		ok: "bg-[var(--kit-bg-subtle)] text-[var(--kit-fg-muted)]",
		exceeded: "bg-[var(--kit-danger)]/10 text-[var(--kit-danger)]",
		unavailable: "bg-[var(--kit-warning)]/10 text-[var(--kit-warning-fg)]",
	}[metric.status];
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-[length:var(--kit-text-base)] font-semibold">{title}</h2>
				<p role="status" className={`rounded-full px-2 py-1 text-[length:var(--kit-text-caption)] ${statusClass}`}>
					{status}
				</p>
			</div>
			<dl className="space-y-3 text-[length:var(--kit-text-label)]">
				<div className="mb-5 flex flex-col gap-2">
					<dt className="text-[var(--kit-fg-muted)]">
						{period === "day" ? t("member.usedToday") : t("member.usedMonth")}
					</dt>
					<dd
						title={tokenTitle(metric.used, unit)}
						className="text-[length:var(--kit-text-display)] font-semibold leading-snug tabular-nums"
					>
						{unknownTime
							? t("member.unknownTime")
							: metric.used === null
								? t("member.pendingFetch")
								: `${numberText(metric.used, unit)} ${unit}`}
					</dd>
				</div>
				<div className="flex flex-wrap justify-between gap-2">
					<dt className="text-[var(--kit-fg-muted)]">
						{period === "day" ? t("member.limitDay") : t("member.limitMonth")}
					</dt>
					<dd title={tokenTitle(metric.limit, unit)} className="font-medium tabular-nums">
						{metric.limit === null ? t("unlimited") : `${numberText(metric.limit, unit)} ${unit}`}
					</dd>
				</div>
				<div className="flex flex-wrap justify-between gap-2">
					<dt className="text-[var(--kit-fg-muted)]">{t("member.remaining")}</dt>
					<dd title={tokenTitle(remaining, unit)} className="font-medium tabular-nums">
						{remainingText()}
					</dd>
				</div>
			</dl>
			{!unknownTime && metric.used !== null && (
				<MeterBar value={metric.used} max={metric.limit ?? 0} unlimited={metric.limit === null} />
			)}
			{provisional > 0 && (
				<p className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
					{t("member.provisionalTime", { amount: numberText(provisional, unit) })}
				</p>
			)}
			{metric.incomplete && (
				<p className="text-[length:var(--kit-text-caption)] text-[var(--kit-warning-fg)]">
					{t("member.incompleteTime")}
				</p>
			)}
			{hint ? <p className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">{hint}</p> : null}
		</>
	);
}

function LimitCard({
	metric,
	title,
	unit,
	testId,
	period = "month",
	hint,
}: {
	metric: UsageLimitMetricState;
	title: string;
	unit: string;
	testId: string;
	period?: "day" | "month";
	hint?: string;
}) {
	return (
		<section
			data-testid={testId}
			className="min-w-0 space-y-5 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-5 [overflow-wrap:anywhere] md:p-6"
		>
			<LimitMetric metric={metric} title={title} unit={unit} period={period} hint={hint} />
		</section>
	);
}

/** 我的用量页：每日/月度 Token 与执行时长限额卡 + 年度每日热力与口径说明。 */
export function MemberUsageView({
	view,
	loading,
	error,
	onReload,
}: {
	view: MemberUsageLimitView;
	loading: boolean;
	error: string | null;
	onReload: () => void;
}) {
	const { t } = useTranslation("usage");
	const calendar = useMemo(() => usageCalendar(view), [view]);
	const eventDuration = view.active_seconds.incomplete !== undefined;
	const dayHint = t("member.dayHint", {
		start: calendar.start,
		reset: formatBeijingTime(view.day_state.reset_at),
	});
	useRefreshOnFocus(onReload);
	return (
		<div className="h-full min-w-0 overflow-y-auto" data-testid="member-usage-limits">
			<div className="mx-auto w-full min-w-0 max-w-6xl space-y-6 px-4 py-6 md:px-8 md:py-8">
				<header className="flex flex-wrap items-start justify-between gap-4">
					<div className="min-w-0">
						<h1 className="text-[length:var(--kit-text-display)] font-semibold leading-snug">
							{t("creditsPage.title")}
						</h1>
						<p className="mt-2 text-[length:var(--kit-text-label)] leading-relaxed text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]">
							{t("resetLine", { month: view.month, time: formatBeijingTime(view.reset_at) })}
						</p>
					</div>
					<button
						type="button"
						disabled={loading}
						onClick={onReload}
						className="min-h-10 shrink-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-4 py-2 text-[length:var(--kit-text-label)] font-medium transition-colors hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50"
					>
						{loading ? t("member.refreshing") : t("member.refresh")}
					</button>
				</header>
				{error && <ErrorState message={error} onRetry={onReload} />}
				<div className={`grid gap-4 md:grid-cols-2 ${eventDuration ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>
					<LimitCard
						metric={view.day_state.tokens}
						title={t("member.dayTitle")}
						unit="Token"
						testId="limit-daily-tokens"
						period="day"
						hint={dayHint}
					/>
					<LimitCard
						metric={view.tokens}
						title={t("member.monthTokenTitle")}
						unit="Token"
						testId="limit-tokens"
						hint={calendar.mixedMonth ? t("member.mixedMonth", { time: calendar.cutover }) : undefined}
					/>
					{eventDuration && (
						<LimitCard
							metric={view.day_state.active_seconds}
							title={t("member.dayDurationTitle")}
							unit={t("member.unitSeconds")}
							testId="limit-daily-active_seconds"
							period="day"
							hint={dayHint}
						/>
					)}
					<LimitCard
						metric={view.active_seconds}
						title={t("member.durationTitle")}
						unit={t("member.unitSeconds")}
						testId="limit-active_seconds"
					/>
				</div>
				<CardShell title={t("member.activityTitle")} hint={activityRange(calendar.days, t)} aside={<HeatLegend />}>
					<YearHeatmap days={calendar.days} />
				</CardShell>
				<div className="space-y-2 rounded-[var(--kit-radius)] bg-[var(--kit-bg-subtle)] p-4 text-[length:var(--kit-text-caption)] leading-relaxed text-[var(--kit-fg-muted)] [overflow-wrap:anywhere] md:p-5">
					<p>{t("member.noteCompute")}</p>
					<p>
						{calendar.beijing
							? t(eventDuration ? "member.noteDurationEvents" : "member.noteEvents")
							: t("member.noteSince", { start: formatBeijingTime(view.accounting_started_at) })}
					</p>
					{calendar.cutover && <p>{t("member.noteCutover", { time: calendar.cutover })}</p>}
					<p>{t("member.noteLimits")}</p>
					<p>{t(eventDuration ? "member.noteDurationCollection" : "member.noteCollection")}</p>
					{view.refreshed_at && <p>{t("member.lastCollected", { time: formatBeijingTime(view.refreshed_at) })}</p>}
				</div>
			</div>
		</div>
	);
}
