import { ReloadOutlined } from "@ant-design/icons";
import type { TemplateUsageLimitView, UsageLimitMetricState } from "@openagentkit/sdk/protocol";
import { Button, Popover, Progress, Result, Tag, Tooltip } from "antd";
import type { TFunction } from "i18next";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type AdminClient, createAdminClient } from "../../lib/admin/index.ts";
import { useAdminQuery } from "../../lib/admin/use-admin-query.ts";
import { adminRequest } from "../../lib/kit.ts";
import styles from "./usage.module.less";
import {
	formatLimit,
	type LimitPeriod,
	LimitPeriodTabs,
	limitsDescription,
	UsageLimitEditor,
} from "./usage-limit-editor.tsx";

export function useUsageLimitAccess() {
	const client = useMemo(() => createAdminClient({ request: adminRequest() }), []);
	const identity = useAdminQuery("usage-limits:identity", (signal) => client.identity(signal));
	return { client, identity, canWrite: Boolean(identity.data) };
}

function timeText(value: string | undefined, t: TFunction<"usage">, timeZone: string = "UTC") {
	return value ? new Date(value).toLocaleString("zh-CN", { timeZone, hourCycle: "h23" }) : t("panels.notUpdated");
}

function usagePeriod(view: MemberUsageLimitView | TemplateUsageLimitView, t: TFunction<"usage">) {
	const zone = view.time_zone ?? (view.accounting_version === "event_v1" ? "Asia/Shanghai" : "UTC");
	const label = zone === "UTC" ? "UTC" : t("limits.beijing");
	const cutover = view.cutover_at && timeText(view.cutover_at, t, "Asia/Shanghai");
	return { zone, label, note: cutover ? t("limits.cutover", { time: cutover }) : "" };
}

function LoadError({ error, onRetry }: { error: string; onRetry: () => void }) {
	const { t } = useTranslation("usage");
	return (
		<Result
			status="error"
			title={error}
			extra={
				<Button size="small" onClick={onRetry}>
					{t("panels.retry")}
				</Button>
			}
		/>
	);
}

export function DefaultUsageLimits({ client, canWrite }: { client: AdminClient; canWrite: boolean }) {
	const { t } = useTranslation("usage");
	const [open, setOpen] = useState(false);
	const [editing, setEditing] = useState(false);
	const policy = useAdminQuery("usage-limits:policy", (signal) => client.usageLimits.policy(signal), { enabled: open });
	return (
		<div className={styles.stack}>
			<Button
				aria-expanded={open}
				onClick={() => {
					setOpen(!open);
					setEditing(false);
				}}
			>
				{t("panels.toggle")}
			</Button>
			{open && (
				<section aria-label={t("panels.defaultSectionAria")} className={styles.limitPanel}>
					<header className={styles.limitHeader}>
						<h3 className={styles.limitTitle}>{t("panels.defaultTitle")}</h3>
						{canWrite && policy.data && !editing && (
							<Button size="small" onClick={() => setEditing(true)}>
								{t("panels.setDefault")}
							</Button>
						)}
					</header>
					<p className={styles.metaText}>{t("panels.defaultHint", { notice: t("limitNotice") })}</p>
					{policy.loading && !policy.data && <p role="status">{t("panels.loadingDefault")}</p>}
					{policy.error && <LoadError error={policy.error} onRetry={() => void policy.refresh()} />}
					{policy.data && (
						<>
							<p className={styles.preLine}>{limitsDescription(policy.data.limits, t)}</p>
							<p className={styles.metaText}>{t("panels.lastSet", { time: timeText(policy.data.updated_at, t) })}</p>
							{editing && canWrite && (
								<UsageLimitEditor
									title={t("editor.defaultTitle")}
									initial={policy.data.limits}
									onSave={async (limits) => {
										await client.usageLimits.setPolicy(limits);
										await policy.refresh();
									}}
									onClose={() => setEditing(false)}
								/>
							)}
						</>
					)}
				</section>
			)}
		</div>
	);
}

// styles 取值为 string | undefined（noUncheckedIndexedAccess），故不加 Record<string> 注解；
// 键与 balance.status 一一对应，值必然存在。
const statusClass = {
	ok: styles.statusOk,
	exceeded: styles.statusExceeded,
	unavailable: styles.statusUnavailable,
};

/** 日维度未设置时的跟随文案：月维度已设置 → 跟随月度，两者都未设置 → 不限量；undefined = 按日数值正常展示。 */
function dayFallbackText(dayLimit: number | null, monthLimit: number | null, unit: string, t: TFunction<"usage">) {
	if (dayLimit !== null) return undefined;
	return monthLimit === null ? t("unlimited") : t("balance.followMonth", { amount: formatLimit(monthLimit, unit, t) });
}

function hasUnknownDuration(metric: UsageLimitMetricState) {
	return metric.incomplete && metric.used === 0;
}

function DurationNotes({ metric }: { metric: UsageLimitMetricState }) {
	const { t } = useTranslation("usage");
	const provisional = metric.provisional_seconds ?? 0;
	return (
		<>
			{provisional > 0 && (
				<p className={styles.metaText}>
					{t("balance.provisionalTime", { amount: formatLimit(provisional, t("unitSeconds"), t) })}
				</p>
			)}
			{metric.incomplete && <p className={styles.statusUnavailable}>{t("balance.incompleteTime")}</p>}
		</>
	);
}

function MetricBalance({
	title,
	metric,
	unit,
	limitText,
	remainingText,
}: {
	title: string;
	metric: UsageLimitMetricState;
	unit: string;
	/** 日维度跟随月度时的覆盖文案（仅日周期传入）；缺省按 metric 自身展示。 */
	limitText?: string;
	remainingText?: string;
}) {
	const { t } = useTranslation("usage");
	const statusLabels: Record<UsageLimitMetricState["status"], string> = {
		ok: t("balance.status.ok"),
		exceeded: t("balance.status.exceeded"),
		unavailable: t("balance.status.unavailable"),
	};
	const unknownTime = hasUnknownDuration(metric);
	const remaining = () => {
		if (remainingText) return remainingText;
		if (metric.limit === null) return t("unlimited");
		if (unknownTime || metric.remaining === null) return t("balance.pendingConfirm");
		if (!metric.incomplete && !metric.provisional_seconds) return formatLimit(metric.remaining, unit, t);
		return t("balance.remainingEstimate", { amount: formatLimit(Math.max(0, metric.remaining), unit, t) });
	};
	return (
		<div className={styles.balanceCard}>
			<h4 className={styles.balanceTitle}>{title}</h4>
			<dl className={styles.balanceGrid}>
				<dt className={styles.balanceLabel}>{t("balance.used")}</dt>
				<dd>
					{unknownTime
						? t("balance.unknownTime")
						: metric.used === null
							? t("balance.pendingConfirm")
							: formatLimit(metric.used, unit, t)}
				</dd>
				<dt className={styles.balanceLabel}>{t("balance.limit")}</dt>
				<dd>{limitText ?? (metric.limit === null ? t("unlimited") : formatLimit(metric.limit, unit, t))}</dd>
				<dt className={styles.balanceLabel}>{t("balance.remaining")}</dt>
				<dd>{remaining()}</dd>
			</dl>
			<p role="status" className={`${styles.statusNote} ${statusClass[metric.status]}`}>
				{statusLabels[metric.status]}
			</p>
			<DurationNotes metric={metric} />
		</div>
	);
}

/** 周期切换 + 当前周期（当月/今日）已用与上限展示；成员与模版视图字段同构，共用一份。 */
function PeriodUsageStatus({
	period,
	onChange,
	view,
	scopeLabel,
}: {
	period: LimitPeriod;
	onChange: (period: LimitPeriod) => void;
	view: TemplateUsageLimitView;
	scopeLabel: string;
}) {
	const { t } = useTranslation("usage");
	const { zone, label, note } = usagePeriod(view, t);
	const active =
		period === "month"
			? { key: view.month, resetAt: view.reset_at, tokens: view.tokens, seconds: view.active_seconds }
			: {
					key: view.day_state.day,
					resetAt: view.day_state.reset_at,
					tokens: view.day_state.tokens,
					seconds: view.day_state.active_seconds,
				};
	return (
		<>
			<div className={styles.scopeRow}>
				<p className={styles.scopeMeta}>
					{t("periodStatus.meta", {
						key: active.key,
						period: period === "month" ? t("period.monthShort") : t("period.dayShort"),
						scope: scopeLabel,
						zone: label,
						reset: timeText(active.resetAt, t, zone),
					})}
				</p>
				<LimitPeriodTabs period={period} onChange={onChange} />
			</div>
			{note && <p className={styles.metaText}>{note}</p>}
			<div className={styles.balanceColumns}>
				<MetricBalance
					title={period === "month" ? t("periodStatus.tokensMonth") : t("periodStatus.tokensDay")}
					metric={active.tokens}
					unit="Token"
					limitText={
						period === "day" ? dayFallbackText(view.day_state.tokens.limit, view.tokens.limit, "Token", t) : undefined
					}
					remainingText={
						period === "day" ? dayFallbackText(view.day_state.tokens.limit, view.tokens.limit, "Token", t) : undefined
					}
				/>
				<MetricBalance
					title={period === "month" ? t("periodStatus.secondsMonth") : t("periodStatus.secondsDay")}
					metric={active.seconds}
					unit={t("unitSeconds")}
					limitText={
						period === "day"
							? dayFallbackText(view.day_state.active_seconds.limit, view.active_seconds.limit, t("unitSeconds"), t)
							: undefined
					}
					remainingText={
						period === "day"
							? dayFallbackText(view.day_state.active_seconds.limit, view.active_seconds.limit, t("unitSeconds"), t)
							: undefined
					}
				/>
			</div>
		</>
	);
}

/** 限额进度行：名称 + 进度条（未设置上限时留空）+ 已用/上限数字；90% 起警示、100% 标红。 */
function LimitMetricRow({
	label,
	sub,
	unit,
	metric,
	limitText,
}: {
	label: string;
	sub: string;
	unit: string;
	metric: UsageLimitMetricState;
	/** 日维度跟随月度时的覆盖文案；缺省按 metric 自身展示。 */
	limitText?: string;
}) {
	const { t } = useTranslation("usage");
	const used = hasUnknownDuration(metric) ? null : metric.used;
	const usedText = used === null ? t("balance.pendingConfirm") : used.toLocaleString("zh-CN");
	const capText = limitText ?? (metric.limit === null ? t("unlimited") : metric.limit.toLocaleString("zh-CN"));
	const ratio = used !== null && metric.limit !== null && metric.limit > 0 ? used / metric.limit : null;
	const percent = ratio === null ? null : Math.min(100, Math.round(ratio * 1000) / 10);
	const strokeColor =
		ratio !== null && ratio >= 1
			? "var(--ant-color-error)"
			: ratio !== null && ratio >= 0.9
				? "var(--ant-color-warning)"
				: undefined;
	return (
		<div className={styles.limitRow}>
			<div className={styles.limitName}>
				{label}
				<small className={styles.limitNameSub}>{sub}</small>
			</div>
			{percent !== null ? (
				<Progress
					className={styles.limitBar}
					aria-label={t("limits.progressAria", { label })}
					percent={percent}
					showInfo={false}
					size="small"
					strokeColor={strokeColor}
				/>
			) : (
				<span aria-hidden="true" />
			)}
			<div className={styles.limitFig}>
				{t("balance.used")} <b>{usedText}</b>
				{used !== null && unit === t("unitSeconds") ? ` ${t("unitSeconds")}` : ""} / {capText}
			</div>
		</div>
	);
}

type MemberUsageLimitView = Awaited<ReturnType<AdminClient["members"]["usageLimit"]>>;

/** 紧凑卡头部：标题 + 作用域 tag + 口径说明 + 周期切换/设置/刷新操作。 */
function LimitCardHead({
	current,
	period,
	onPeriodChange,
	canWrite,
	editing,
	onEdit,
	refreshDisabled,
	refreshing,
	onRefresh,
}: {
	current: MemberUsageLimitView | null;
	period: LimitPeriod;
	onPeriodChange: (period: LimitPeriod) => void;
	canWrite: boolean;
	editing: boolean;
	onEdit: () => void;
	refreshDisabled: boolean;
	refreshing: boolean;
	onRefresh: () => void;
}) {
	const { t } = useTranslation("usage");
	return (
		<div className={styles.limitCardHead}>
			<h3 className={styles.limitTitle}>{t("panels.limitTitle")}</h3>
			{current && <Tag>{current.override ? t("panels.scopePersonal") : t("panels.scopeFollowDefault")}</Tag>}
			<span className={styles.metaText}>{t("panels.agentAggregateHint")}</span>
			<div className={styles.limitCardActions}>
				{current && <LimitPeriodTabs period={period} onChange={onPeriodChange} />}
				{canWrite && current && !editing && (
					<Button size="small" onClick={onEdit}>
						{t("panels.setLimit")}
					</Button>
				)}
				<Tooltip title={t("panels.refresh")}>
					<Button
						size="small"
						type="text"
						aria-label={t("panels.refresh")}
						icon={<ReloadOutlined />}
						loading={refreshing}
						disabled={refreshDisabled}
						onClick={onRefresh}
					/>
				</Tooltip>
			</div>
		</div>
	);
}

/** 当前周期的限额进度区：两行进度 + 元信息（周期/重置/计量/更新 + 规则说明弹层）+ 超限警示。 */
function LimitOverview({ current, period }: { current: MemberUsageLimitView; period: LimitPeriod }) {
	const { t } = useTranslation("usage");
	const { zone, label, note } = usagePeriod(current, t);
	const active =
		period === "month"
			? { key: current.month, resetAt: current.reset_at, tokens: current.tokens, seconds: current.active_seconds }
			: {
					key: current.day_state.day,
					resetAt: current.day_state.reset_at,
					tokens: current.day_state.tokens,
					seconds: current.day_state.active_seconds,
				};
	const fallbackFor = (dayLimit: number | null, monthLimit: number | null, unit: string) =>
		period === "day" ? dayFallbackText(dayLimit, monthLimit, unit, t) : undefined;
	const statusLabels: Record<UsageLimitMetricState["status"], string> = {
		ok: t("balance.status.ok"),
		exceeded: t("balance.status.exceeded"),
		unavailable: t("balance.status.unavailable"),
	};
	return (
		<>
			<div className={styles.limitRows}>
				<LimitMetricRow
					label={t("limits.tokenLabel")}
					sub={t("limits.tokenSub")}
					unit="Token"
					metric={active.tokens}
					limitText={fallbackFor(current.day_state.tokens.limit, current.tokens.limit, "Token")}
				/>
				<LimitMetricRow
					label={t("limits.runtimeLabel")}
					sub={t("limits.runtimeSub")}
					unit={t("unitSeconds")}
					metric={active.seconds}
					limitText={fallbackFor(
						current.day_state.active_seconds.limit,
						current.active_seconds.limit,
						t("unitSeconds"),
					)}
				/>
			</div>
			<DurationNotes metric={active.seconds} />
			<p className={styles.limitMeta}>
				{t("limits.rowMeta", {
					key: active.key,
					period: period === "month" ? t("period.monthShort") : t("period.dayShort"),
					zone: label,
					reset: timeText(active.resetAt, t, zone),
					started: timeText(current.accounting_started_at, t, zone),
					updated: timeText(current.refreshed_at, t, zone),
				})}
				<Popover
					content={<span className={styles.preLine}>{t("limitNotice")}</span>}
					title={t("limits.rulesTitle")}
					trigger="click"
				>
					<button type="button" className={styles.popLink}>
						{t("limits.rulesButton")}
					</button>
				</Popover>
			</p>
			{note && <p className={styles.metaText}>{note}</p>}
			{(active.tokens.status !== "ok" || active.seconds.status !== "ok") && (
				<div role="status" className={styles.limitStatuses}>
					{active.tokens.status !== "ok" && (
						<p className={`${styles.statusNote} ${statusClass[active.tokens.status]}`}>
							{t("limits.tokenLabel")} {statusLabels[active.tokens.status]}
						</p>
					)}
					{active.seconds.status !== "ok" && (
						<p className={`${styles.statusNote} ${statusClass[active.seconds.status]}`}>
							{t("limits.runtimeLabel")} {statusLabels[active.seconds.status]}
						</p>
					)}
				</div>
			)}
		</>
	);
}

/** 月度/日度限额紧凑卡：头部 + 进度条行 + 元信息，编辑器就地展开。 */
export function MemberUsageLimits({
	memberId,
	initiallyEditing = false,
}: {
	memberId: string;
	initiallyEditing?: boolean;
}) {
	const { t } = useTranslation("usage");
	const { client, identity, canWrite } = useUsageLimitAccess();
	const [editing, setEditing] = useState(initiallyEditing);
	const [period, setPeriod] = useState<LimitPeriod>("month");
	const view = useAdminQuery(
		`usage-limits:member:${memberId}`,
		(signal) => client.members.usageLimit(memberId, signal),
		{
			enabled: canWrite,
		},
	);
	const policy = useAdminQuery("usage-limits:member-defaults", (signal) => client.usageLimits.policy(signal), {
		enabled: editing && canWrite,
	});
	const current = view.data;
	return (
		<section aria-label={t("panels.memberSectionAria")} className={styles.limitCard}>
			<LimitCardHead
				current={current ?? null}
				period={period}
				onPeriodChange={setPeriod}
				canWrite={canWrite}
				editing={editing}
				onEdit={() => setEditing(true)}
				refreshDisabled={!canWrite || editing}
				refreshing={view.loading && !current}
				onRefresh={() => void view.refresh()}
			/>
			{(identity.loading || view.loading) && !current && <p role="status">{t("panels.loading")}</p>}
			{identity.error && <LoadError error={identity.error} onRetry={() => void identity.refresh()} />}
			{view.error && <LoadError error={view.error} onRetry={() => void view.refresh()} />}
			{current && <LimitOverview current={current} period={period} />}
			{editing && canWrite && current && (
				<>
					{policy.error && (
						<LoadError
							error={t("panels.policyLoadFailed", { error: policy.error })}
							onRetry={() => void policy.refresh()}
						/>
					)}
					<UsageLimitEditor
						title={t("editor.memberTitle")}
						initial={current.limits}
						defaults={policy.data?.limits}
						canReset={current.override !== null}
						onSave={async (limits) => {
							await client.members.setUsageLimit(memberId, limits);
							await view.refresh();
						}}
						onReset={async () => {
							await client.members.resetUsageLimit(memberId);
							await view.refresh();
						}}
						onClose={() => setEditing(false)}
					/>
				</>
			)}
		</section>
	);
}

/** 模版限额：只统计从该模版上架条目发起的会话；未设置覆盖时不限量。 */
export function TemplateUsageLimits({
	templateId,
	initiallyEditing = false,
}: {
	templateId: string;
	initiallyEditing?: boolean;
}) {
	const { t } = useTranslation("usage");
	const { client, identity, canWrite } = useUsageLimitAccess();
	const [editing, setEditing] = useState(initiallyEditing);
	const [period, setPeriod] = useState<LimitPeriod>("month");
	const view = useAdminQuery(
		`usage-limits:template:${templateId}`,
		(signal) => client.usage.templateLimit(templateId, signal),
		{
			enabled: canWrite,
		},
	);
	const current = view.data;
	return (
		<section aria-label={t("panels.templateSectionAria")} className={styles.limitPanel}>
			<header className={styles.limitHeader}>
				<h3 className={styles.limitTitle}>{t("panels.limitTitle")}</h3>
				<div className={styles.limitActions}>
					<Button
						size="small"
						loading={view.loading && !current}
						disabled={!canWrite || editing}
						onClick={() => void view.refresh()}
					>
						{t("panels.refresh")}
					</Button>
					{canWrite && current && !editing && (
						<Button size="small" onClick={() => setEditing(true)}>
							{t("panels.setLimit")}
						</Button>
					)}
				</div>
			</header>
			<p className={styles.metaText}>{t("panels.templateHint", { notice: t("limitNotice") })}</p>
			{(identity.loading || view.loading) && !current && <p role="status">{t("panels.loading")}</p>}
			{identity.error && <LoadError error={identity.error} onRetry={() => void identity.refresh()} />}
			{view.error && <LoadError error={view.error} onRetry={() => void view.refresh()} />}
			{current && (
				<>
					<PeriodUsageStatus
						period={period}
						onChange={setPeriod}
						view={current}
						scopeLabel={current.override ? t("panels.scopeTemplate") : t("panels.scopeUnset")}
					/>
					{editing && canWrite && (
						<UsageLimitEditor
							title={t("editor.templateTitle")}
							initial={current.limits}
							canReset={current.override !== null}
							onSave={async (limits) => {
								await client.usage.setTemplateLimit(templateId, limits);
								await view.refresh();
							}}
							onReset={
								current.override
									? async () => {
											await client.usage.resetTemplateLimit(templateId);
											await view.refresh();
										}
									: undefined
							}
							onClose={() => setEditing(false)}
						/>
					)}
				</>
			)}
		</section>
	);
}
