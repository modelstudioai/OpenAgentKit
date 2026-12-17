import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
	KitError,
	type MemberUsageLimitView,
	type SessionEvent,
	type TemplateUsageLimitView,
	type TemplateUsageTrend,
	type ToolApprovalDecision,
	type UsageLimitConfig,
	UsageLimitConfigSchema,
	type UsageLimitMetricState,
	type UsageLimitPolicy,
} from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../../config.ts";
import { CatalogAgentsEntity } from "../../../entity/tables/catalog-agents.entity.ts";
import { KitTemplateListingsEntity } from "../../../entity/tables/kit-template-listings.entity.ts";
import { KitUsageLimitOverridesEntity } from "../../../entity/tables/kit-usage-limit-overrides.entity.ts";
import { KitUsageLimitPolicyEntity } from "../../../entity/tables/kit-usage-limit-policy.entity.ts";
import { KitUsageLimitTemplatesEntity } from "../../../entity/tables/kit-usage-limit-templates.entity.ts";
import { GatewaySendRejectedError } from "../../../gateway/shared/send-error.ts";
import type { GatewaySendInput, GatewaySessionInfo, ProviderGateway } from "../../../gateway/types.ts";
import { StoreDatabase } from "../../../store/database.ts";
import { createEventBufferRegistry, type EventBufferRegistry } from "../../../utils/event-buffer.ts";
import { KIT_CONFIG, KIT_EVENT_BUFFERS, KIT_PROVIDER_GATEWAY } from "../../../utils/injection-tokens.ts";
import { UsageCalendar } from "../../../utils/usage-calendar.ts";
import { AuditService } from "../audit.ts";
import { MemberDirectoryService } from "../member-directory.ts";
import { SessionHistoryService } from "../session/session-history.ts";
import { SessionIndexService } from "../session/session-index.ts";
import { SessionRuntimeService } from "../session/session-runtime.ts";
import { SessionUsageSnapshotService } from "./session-usage-snapshot.ts";
import { UsageAccountingService, type UsageLimitRequest, type UsageLimitSession } from "./usage-accounting.ts";
import { type Collection, UsageCollectionService } from "./usage-collection.ts";
import { UsageReportService } from "./usage-report.ts";

type Accepted = { event_ids: string[] };
export type RecordSendTurn = () => void | Promise<void | (() => Promise<void>)>;
type UsageLimitTimingConfig = Partial<ServerConfig> & {
	usageLimitTiming?: { now?: () => Date; timeoutMs?: number };
};

/** 成员及条目准入。在全库切换点前后分别采用旧账和事件计量。 */
@Injectable()
export class UsageLimitService {
	private readonly now;
	private readonly collector: UsageCollectionService;
	private readonly reports: UsageReportService;
	/** 准入锁序恒为成员锁 → 条目锁，补采与合计判断按条目串行。 */
	private readonly templateLocks = new Map<string, Promise<unknown>>();

	constructor(
		@Inject(UsageAccountingService) private readonly accounting: UsageAccountingService,
		@Inject(MemberDirectoryService) private readonly members: MemberDirectoryService,
		@Inject(SessionIndexService) private readonly sessionIndex: SessionIndexService,
		@Inject(SessionUsageSnapshotService) private readonly snapshots: SessionUsageSnapshotService,
		@Inject(KIT_PROVIDER_GATEWAY) gateway: ProviderGateway,
		@Inject(SessionHistoryService) private readonly sessionHistory: SessionHistoryService,
		@Inject(AuditService) private readonly audit: AuditService,
		@Inject(KIT_EVENT_BUFFERS) private readonly buffers: EventBufferRegistry,
		@Inject(KIT_CONFIG) config: UsageLimitTimingConfig,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(SessionRuntimeService) private readonly runtime: SessionRuntimeService,
	) {
		this.now = config.usageLimitTiming?.now ?? (() => new Date());
		this.collector = new UsageCollectionService(
			db,
			accounting,
			snapshots,
			gateway,
			this.now,
			config.usageLimitTiming?.timeoutMs ?? 15_000,
		);
		this.reports = new UsageReportService(accounting, this.collector);
	}

	onModuleInit() {
		return this.collector.start();
	}
	onModuleDestroy() {
		return this.collector.stop();
	}
	enqueueUsage(sessionId: string, event?: SessionEvent) {
		this.collector.enqueue(sessionId, event);
	}
	captureUsageBeforeDelete(sessionId: string, final: GatewaySessionInfo) {
		return this.collector.capture(sessionId, final);
	}

	// 四个限额均为 NULL 是显式不限量，和没有覆盖行是两种状态。查询完整实体以保留该行。
	private limitConfig(row: UsageLimitConfig | null): UsageLimitConfig | null {
		if (!row) return null;
		const { daily_tokens, daily_active_seconds, monthly_tokens, monthly_active_seconds } = row;
		return { daily_tokens, daily_active_seconds, monthly_tokens, monthly_active_seconds };
	}

	private hasUsageLimits(limits: UsageLimitConfig) {
		return (
			limits.monthly_tokens !== null ||
			limits.monthly_active_seconds !== null ||
			limits.daily_tokens !== null ||
			limits.daily_active_seconds !== null
		);
	}

	/** 日维度不得高于月维度：日上限超过月上限时，月闸门在当月内必然先拦截，日维度形同虚设。
	 * 日维度未设置（null）时不做该校验——它跟随月度约束，由月闸门兜底。 */
	private assertPeriodOrder(config: UsageLimitConfig) {
		if (config.daily_tokens !== null && config.monthly_tokens !== null && config.daily_tokens > config.monthly_tokens)
			throw new KitError("invalid_request", "日 Token 上限不能高于月度 Token 上限");
		if (
			config.daily_active_seconds !== null &&
			config.monthly_active_seconds !== null &&
			config.daily_active_seconds > config.monthly_active_seconds
		)
			throw new KitError("invalid_request", "日执行时长上限不能高于月度执行时长上限");
	}
	/** 单指标限额断言（成员维度）：unavailable 一律拒发；exceeded 拒绝后续发送，本轮已受理的不强制停止。 */
	private assertMemberMetric(
		name: "tokens" | "active_seconds",
		period: "month" | "day",
		periodKey: string,
		state: UsageLimitMetricState,
		resetAt: string,
	) {
		if (state.limit === null) return;
		if (state.status === "unavailable")
			throw new KitError("conflict", "当前用量暂不可确认，请稍后重试；不会发送新消息", {
				retryable: true,
				details: { metric: name, usage_unavailable: true },
			});
		if (state.status === "exceeded") {
			const unit = name === "tokens" ? "Token 用量已达到限额" : "执行时长已达到限额";
			throw new KitError("quota_exceeded", `${periodKey}${period === "month" ? " 月" : ""}${unit}`, {
				details: {
					metric: name,
					period,
					...(period === "month" ? { month: periodKey } : { day: periodKey }),
					limit: state.limit,
					used: state.used,
					remaining: state.remaining,
					reset_at: resetAt,
				},
			});
		}
	}

	private assertAvailable(current: MemberUsageLimitView, durationDay?: string) {
		this.assertMemberMetric("tokens", "month", current.month, current.tokens, current.reset_at);
		const calendar = durationDay && current.cutover_at ? new UsageCalendar(current.cutover_at, this.now()) : undefined;
		const month = durationDay?.slice(0, 7) ?? current.month;
		this.assertMemberMetric(
			"active_seconds",
			"month",
			month,
			current.active_seconds,
			calendar?.monthReset(month) ?? current.reset_at,
		);
		this.assertMemberMetric(
			"tokens",
			"day",
			current.day_state.day,
			current.day_state.tokens,
			current.day_state.reset_at,
		);
		this.assertMemberMetric(
			"active_seconds",
			"day",
			durationDay ?? current.day_state.day,
			current.day_state.active_seconds,
			calendar?.dayReset(durationDay) ?? current.day_state.reset_at,
		);
	}

	/** 模版限额超限错误：月与日的明细键名、重置时间不同。 */
	private templateQuotaError(
		calendar: UsageCalendar,
		name: string,
		period: "month" | "day",
		periodKey: string,
		limit: number,
		used: number,
	): KitError {
		const unit = name === "tokens" ? "Token 用量已达到限额" : "执行时长已达到限额";
		const details = {
			metric: name,
			scope: "template",
			period,
			[period]: periodKey,
			limit,
			used,
			remaining: limit - used,
			reset_at: period === "month" ? calendar.monthReset(periodKey) : calendar.dayReset(periodKey),
		};
		return new KitError("quota_exceeded", `${periodKey}${period === "month" ? " 月" : ""}该模版${unit}`, { details });
	}

	/** 模版限额仅在管理员设置覆盖时生效；用量不可确认时与成员限额同样拒发。 */
	private assertTemplateMetric(
		calendar: UsageCalendar,
		name: string,
		period: "month" | "day",
		periodKey: string,
		limit: number | null,
		used: number,
		unknown: boolean,
	) {
		if (limit === null) return;
		if (unknown)
			throw new KitError("conflict", "当前用量暂不可确认，请稍后重试；不会发送新消息", {
				retryable: true,
				details: { metric: name, usage_unavailable: true, scope: "template" },
			});
		if (used >= limit) throw this.templateQuotaError(calendar, name, period, periodKey, limit, used);
	}

	private uncertainSendError() {
		return new KitError("conflict", "此前发送结果尚未确认，不会重复发送；请查看会话，必要时确认删除后新建会话", {
			retryable: false,
		});
	}

	private async limitsFor(memberId: string) {
		return (await this.override(memberId)) ?? (await this.policy()).limits;
	}

	async setPolicy(config: UsageLimitConfig, by: string) {
		const parsed = UsageLimitConfigSchema.parse(config);
		this.assertPeriodOrder(parsed);
		await this.savePolicy(parsed, by, this.now().toISOString());
		await this.audit.append({ subject: by, action: "usage_limits.policy.set", detail: parsed });
		return await this.policy();
	}

	member(memberId: string, options: { dailyDays?: number } = {}) {
		return this.collector.locked(memberId, () => this.load(memberId, options.dailyDays));
	}

	setMember(memberId: string, config: UsageLimitConfig, by: string) {
		return this.collector.locked(memberId, async () => {
			await this.requireMember(memberId);
			const parsed = UsageLimitConfigSchema.parse(config);
			this.assertPeriodOrder(parsed);
			await this.setOverride(memberId, parsed, by, this.now().toISOString());
			await this.audit.append({ subject: by, action: "usage_limits.member.set", target: memberId, detail: parsed });
			return this.load(memberId);
		});
	}

	resetMember(memberId: string, by: string) {
		return this.collector.locked(memberId, async () => {
			await this.requireMember(memberId);
			await this.resetOverride(memberId);
			await this.audit.append({ subject: by, action: "usage_limits.member.reset", target: memberId });
			return this.load(memberId);
		});
	}

	async template(templateId: string) {
		return await this.templateView(templateId);
	}

	templateDailyTrend(templateId: string | null, days: number): Promise<TemplateUsageTrend> {
		return this.reports.templateDailyTrend(templateId, days);
	}

	async setTemplate(templateId: string, config: UsageLimitConfig, by: string) {
		const parsed = UsageLimitConfigSchema.parse(config);
		this.assertPeriodOrder(parsed);
		await this.setTemplateOverride(templateId, parsed, by, this.now().toISOString());
		await this.audit.append({ subject: by, action: "usage_limits.template.set", target: templateId, detail: parsed });
		return await this.templateView(templateId);
	}

	async resetTemplate(templateId: string, by: string) {
		await this.resetTemplateOverride(templateId);
		await this.audit.append({ subject: by, action: "usage_limits.template.reset", target: templateId });
		return await this.templateView(templateId);
	}

	async isMember(subjectId: string) {
		return Boolean(await this.members.findById(subjectId));
	}

	runSend(
		sessionId: string,
		input: GatewaySendInput,
		recordTurn: RecordSendTurn | undefined,
		send: () => Promise<Accepted>,
		authorize?: () => Promise<void>,
	) {
		return this.execute(
			sessionId,
			`message:${input.clientMessageId ?? randomUUID()}`,
			createHash("sha256").update(input.text).digest("hex"),
			{ recordTurn, send, authorize },
		);
	}

	runApproval(
		sessionId: string,
		decision: ToolApprovalDecision,
		send: () => Promise<Accepted>,
		authorize?: () => Promise<void>,
	) {
		if (decision.result === "deny") return this.submitAuthorized(send, authorize);
		return this.execute(
			sessionId,
			`approval:${decision.batch_id}:${decision.call_id}`,
			createHash("sha256").update(JSON.stringify(decision)).digest("hex"),
			{ send, authorize, continuation: true },
		);
	}

	private async templateLocked<T>(entryId: string, work: () => Promise<T>): Promise<T> {
		const previous = this.templateLocks.get(entryId) ?? Promise.resolve();
		const task = previous.catch(() => {}).then(work);
		this.templateLocks.set(entryId, task);
		try {
			return await task;
		} finally {
			if (this.templateLocks.get(entryId) === task) this.templateLocks.delete(entryId);
		}
	}

	private async requireMember(memberId: string) {
		if (!(await this.members.findById(memberId))) throw new KitError("not_found", "成员不存在");
		return await this.accounting.prepare(memberId, this.now().toISOString());
	}

	private async collectAdmission(memberId: string, sessionId: string, month: string, result: Collection) {
		const calendar = await this.collector.calendar();
		const limited = this.hasUsageLimits(await this.limitsFor(memberId));
		const requests = await this.accounting.pending(memberId);
		const pending = new Set(requests.map((request) => request.session_id));
		// 不限量也采集目标基线，但不等待无关历史。启用限额时核对本月用量及尚未结束的旧轮。
		// 已删除会话使用本地用量，终态可解除旧请求对其他会话的保护。
		const collected = await this.collector.collect(
			memberId,
			async (id, admittedMonth, row) =>
				id === sessionId ||
				(limited &&
					(admittedMonth === month ||
						admittedMonth === result.durationDay?.slice(0, 7) ||
						pending.has(id) ||
						(calendar.active && !!row.sync_pending))) ||
				(pending.has(id) && Boolean((await this.snapshots.get(id))?.deleted_at)),
			result,
		);
		for (const request of requests) {
			if (collected.deleted.has(request.session_id))
				await this.accounting.settle(request.session_id, request.request_key);
		}
		return collected;
	}

	private async view(
		memberId: string,
		started: string,
		collected: Collection,
		month: string,
		targetSession?: string,
		dailyDays?: number,
	) {
		const override = await this.override(memberId);
		const limits = override ?? (await this.policy()).limits;
		return this.reports.member(limits, override, memberId, started, collected, month, targetSession, dailyDays);
	}

	private templateRows(entryId: string, month: string, calendar: UsageCalendar, collected: Collection) {
		return this.accounting
			.templateSessions(entryId, calendar.active ? undefined : month)
			.then((rows) =>
				rows.filter(
					(row) =>
						row.admission_month === month ||
						row.admission_month === collected.durationDay?.slice(0, 7) ||
						row.sync_pending,
				),
			);
	}

	private sameProjection(before: UsageLimitSession[], after: UsageLimitSession[]) {
		// 只比较影响增量的基线。其他成员在网络查询期间可能已将这批事件写入共享账本。
		const keys: (keyof UsageLimitSession)[] = [
			"session_id",
			"input_tokens",
			"output_tokens",
			"active_seconds",
			"admission_month",
			"admission_day",
			"expected_input",
			"expected_output",
			"events_from",
			"sync_pending",
			"gap_from",
			"gap_until",
		];
		return (
			before.length === after.length && before.every((row, i) => keys.every((key) => row[key] === after[i]?.[key]))
		);
	}

	/** 条目锁内的准入判断：先只读补采清单里尚未读取的会话，再按账本 + 未入账增量做共享限额检查。 */
	private async admitTemplate(entryId: string, month: string, collected: Collection, override: UsageLimitConfig) {
		const calendar = await this.collector.calendar();
		const rows = await this.templateRows(entryId, month, calendar, collected);
		await this.collector.previewTemplateSessions(rows, collected, calendar);
		const totals = await this.db.transaction(async () => {
			const latest = await this.templateRows(entryId, month, calendar, collected);
			if (!this.sameProjection(rows, latest))
				throw new KitError("conflict", "模版用量发生变化，请重试", {
					retryable: true,
					details: { usage_unavailable: true },
				});
			return this.reports.templateAdmissionTotals(calendar, entryId, month, rows, collected);
		});
		this.assertTemplateMetric(
			calendar,
			"tokens",
			"month",
			month,
			override.monthly_tokens,
			totals.tokens,
			totals.monthTokensUnknown,
		);
		this.assertTemplateMetric(
			calendar,
			"active_seconds",
			"month",
			totals.durationMonth,
			override.monthly_active_seconds,
			totals.seconds,
			totals.monthSecondsUnknown,
		);
		// 日账无未知标记；本月相关会话读取失败时今日合计可能缺增量，按不可确认拒发。
		this.assertTemplateMetric(
			calendar,
			"tokens",
			"day",
			totals.dayKey,
			override.daily_tokens,
			totals.dayTokens,
			totals.dayTokensUnknown,
		);
		this.assertTemplateMetric(
			calendar,
			"active_seconds",
			"day",
			totals.durationDay,
			override.daily_active_seconds,
			totals.daySeconds,
			totals.daySecondsUnknown,
		);
	}

	/** 模版限额准入：其他成员已发生、尚未采集的消耗以只读补采计入合计（不入账，自有基线
	 * 仍只在成员锁内写入）；本次读取失败、字段缺失或计数倒退的会话不得凭旧账本放行。 */
	private async assertTemplateAdmission(entryId: string | null | undefined, month: string, collected: Collection) {
		if (!entryId) return;
		const override = await this.templateOverrideByEntry(entryId);
		if (!override || !this.hasUsageLimits(override)) return;
		await this.templateLocked(entryId, () => this.admitTemplate(entryId, month, collected, override));
	}

	private async templateView(templateId: string): Promise<TemplateUsageLimitView> {
		return this.reports.template(
			templateId,
			await this.templateEntryId(templateId),
			await this.templateOverride(templateId),
		);
	}

	private async history(sessionId: string) {
		const controller = new AbortController();
		// 其他会话可能没有活跃 pump；一次性读取不得向共享注册表遗留空缓冲。
		const registry = this.buffers.get(sessionId) ? this.buffers : createEventBufferRegistry();
		try {
			return await this.collector.bounded(
				this.sessionHistory.readApprovalSnapshot(sessionId, registry, controller.signal),
			);
		} finally {
			controller.abort();
		}
	}

	private replay(previous: UsageLimitRequest | undefined, hash: string): Accepted | undefined {
		if (!previous) return undefined;
		if (previous.request_hash !== hash) throw new KitError("conflict", "请求标识已用于其他内容，请重新发送");
		if (previous.event_ids && ["accepted", "settled"].includes(previous.status))
			return { event_ids: JSON.parse(previous.event_ids) as string[] };
		throw this.uncertainSendError();
	}

	/** POST 成功只代表受理。必须出现较新的主会话结束状态，才允许下一轮消费。 */
	private async confirmFinished(request: UsageLimitRequest, collected: Collection) {
		if (!this.runtime.detailEnded(collected.details.get(request.session_id)))
			throw new KitError("conflict", "上一轮执行尚未结束，请等待或中断后重试", { retryable: true });
		const snapshot = await this.history(request.session_id);
		if (
			!this.runtime.requestFinished(
				snapshot.events,
				snapshot.latestStatus,
				request,
				this.buffers.get(request.session_id),
			)
		)
			throw new KitError("conflict", "上一轮结果尚未确认，请稍后重试", { retryable: true });
		await this.accounting.settle(request.session_id, request.request_key);
	}

	private async checkPending(memberId: string, collected: Collection, continuationSession?: string) {
		for (const request of await this.accounting.pending(memberId)) {
			if (request.status !== "accepted") throw this.uncertainSendError();
			if (request.session_id === continuationSession) continue;
			await this.confirmFinished(request, collected);
		}
	}

	private async load(memberId: string, dailyDays = 30) {
		const started = await this.requireMember(memberId);
		return await this.view(
			memberId,
			started,
			await this.collector.collect(memberId),
			(await this.collector.calendar()).month,
			undefined,
			dailyDays,
		);
	}

	private async submitAuthorized(
		send: () => Promise<Accepted>,
		authorize?: () => Promise<void>,
		rollback?: (() => Promise<void>) | void,
	) {
		try {
			await authorize?.();
		} catch (error) {
			// 尚未提交给 Provider，回滚本次受理记录并保留原鉴权错误。
			await rollback?.();
			throw error;
		}
		return send();
	}

	private async finishSend(sessionId: string, key: string, send: () => Promise<Accepted>, reject: () => Promise<void>) {
		try {
			const result = await this.collector.bounded(send());
			await this.accounting.accepted(sessionId, key, result.event_ids);
			return result;
		} catch (error) {
			if (error instanceof GatewaySendRejectedError) {
				try {
					await reject();
				} catch {
					// 回滚未提交时保留 sending，避免只清除部分受理状态后放行。
					throw this.uncertainSendError();
				}
				throw error;
			}
			try {
				await this.accounting.uncertain(sessionId, key);
			} catch {
				/* sending 仍能在重启后保护结果不明。 */
			}
			throw this.uncertainSendError();
		}
	}

	private async optionalStatusMarker(sessionId: string) {
		// Provider 可返回空 event_ids；保存发送前状态才能区分旧 idle 与本轮结束。
		try {
			return this.runtime.statusMarker((await this.history(sessionId)).latestStatus, this.buffers.get(sessionId));
		} catch {
			// 不限量时不因历史读取失败拒绝；空 ID 的受理结果后续保持待确认。
			return null;
		}
	}

	private async admissionMonth(sessionId: string, continuation: boolean, at = this.now()) {
		const calendar = await this.collector.calendar(at);
		return (
			(!calendar.active && continuation && (await this.accounting.session(sessionId))?.admission_month) ||
			calendar.month
		);
	}

	private async assertNoUncertain(memberId: string) {
		if ((await this.accounting.pending(memberId)).some((request) => request.status !== "accepted"))
			throw this.uncertainSendError();
	}

	private async execute(
		sessionId: string,
		key: string,
		hash: string,
		{
			send,
			authorize,
			recordTurn,
			continuation = false,
		}: {
			send: () => Promise<Accepted>;
			authorize?: () => Promise<void>;
			recordTurn?: RecordSendTurn;
			continuation?: boolean;
		},
	): Promise<Accepted> {
		const local = await this.sessionIndex.get(sessionId);
		if (local?.purpose !== "experience" || !(await this.members.findById(local.subject_id))) {
			await authorize?.();
			const rollbackTurn = await recordTurn?.();
			return this.submitAuthorized(send, authorize, rollbackTurn);
		}
		return this.collector.locked(local.subject_id, async () => {
			const existing = this.replay(await this.accounting.request(sessionId, key), hash);
			if (existing) return existing;
			const started = await this.requireMember(local.subject_id);
			const collection = this.collector.empty();
			if (continuation && (await this.collector.calendar()).active) {
				collection.durationDay = await this.accounting.durationDay(sessionId);
			}
			const collected = await this.collectAdmission(
				local.subject_id,
				sessionId,
				await this.admissionMonth(sessionId, continuation),
				collection,
			);
			const current = await this.view(
				local.subject_id,
				started,
				collected,
				await this.admissionMonth(sessionId, continuation),
				sessionId,
			);
			let previousStatus: string | null = null;
			let executionChecked = false;
			const checkExecution = async () => {
				// 异步采集期间可能从不限量切为限量；补齐新政策需要的会话后才作准入判断。
				await this.collectAdmission(
					local.subject_id,
					sessionId,
					await this.admissionMonth(sessionId, continuation),
					collected,
				);
				this.assertAvailable(
					await this.view(
						local.subject_id,
						started,
						collected,
						await this.admissionMonth(sessionId, continuation),
						sessionId,
					),
					collected.durationDay,
				);
				await this.checkPending(local.subject_id, collected, continuation ? sessionId : undefined);
				const info = collected.details.get(sessionId);
				const status = (await this.history(sessionId)).latestStatus;
				previousStatus = this.runtime.statusMarker(status, this.buffers.get(sessionId));
				if (!continuation && (!this.runtime.detailEnded(info) || (status && !this.runtime.eventEnded(status))))
					throw new KitError("conflict", "会话仍在执行，请等待或中断后重试", { retryable: true });
				executionChecked = true;
			};
			if (this.hasUsageLimits(current.limits)) {
				await checkExecution();
			} else {
				previousStatus = await this.optionalStatusMarker(sessionId);
			}
			// 读取失败不会挡未启用的维度；已有结果不明的请求始终不能自动重发。
			await this.assertNoUncertain(local.subject_id);
			// 全局政策可能在网络采集期间变更；使用真正发送前的有效政策，不缓存旧的不限量配置。
			if (this.hasUsageLimits(await this.limitsFor(local.subject_id)) && !executionChecked) await checkExecution();
			// 此同步检查是准入点；之后才记受理账本，不在记账后因政策变更追溯拒绝。
			const admittedAt = this.now();
			const calendar = await this.collector.calendar(admittedAt);
			const admittedMonth = await this.admissionMonth(sessionId, continuation, admittedAt);
			this.assertAvailable(
				await this.view(local.subject_id, started, collected, admittedMonth, sessionId),
				collected.durationDay,
			);
			await this.assertTemplateAdmission(local.catalog_entry_id, admittedMonth, collected);
			await authorize?.();
			const checked = await this.collector.calendar();
			if (checked.day !== calendar.day || checked.active !== calendar.active)
				throw new KitError("conflict", "用量周期已重置，请重试", { retryable: true });
			const { reject, rollbackTurn } = await this.db.transaction(async () => {
				const rollbackTurn = await recordTurn?.();
				const reject = await this.accounting.begin({
					sessionId,
					memberId: local.subject_id,
					key,
					hash,
					month: calendar.month,
					day: calendar.active ? calendar.day : undefined,
					previousStatus,
					now: admittedAt.toISOString(),
					continuation,
					available: collected.observations.get(sessionId) ?? { tokens: false, active_seconds: false },
				});
				return { reject, rollbackTurn };
			});
			return this.submitAuthorized(
				() => this.finishSend(sessionId, key, send, reject),
				authorize,
				() =>
					this.db.transaction(async () => {
						await reject();
						await rollbackTurn?.();
					}),
			);
		});
	}

	async policy(): Promise<UsageLimitPolicy> {
		const row = await this.db.read((manager) => manager.findOneByOrFail(KitUsageLimitPolicyEntity, { id: 1 }));
		return {
			limits: {
				monthly_tokens: row.monthly_tokens,
				monthly_active_seconds: row.monthly_active_seconds,
				daily_tokens: row.daily_tokens,
				daily_active_seconds: row.daily_active_seconds,
			},
			...(row.updated_at ? { updated_at: row.updated_at } : {}),
			...(row.updated_by ? { updated_by: row.updated_by } : {}),
		};
	}

	private async savePolicy(config: UsageLimitConfig, by: string, now: string) {
		await this.db.write((manager) =>
			manager.update(KitUsageLimitPolicyEntity, { id: 1 }, { ...config, updated_by: by, updated_at: now }),
		);
	}

	private async override(memberId: string): Promise<UsageLimitConfig | null> {
		const row = await this.db.read((manager) =>
			manager.findOneBy(KitUsageLimitOverridesEntity, { member_id: memberId }),
		);
		return this.limitConfig(row);
	}

	private async setOverride(memberId: string, config: UsageLimitConfig, by: string, now: string) {
		await this.db.write((manager) =>
			manager.upsert(
				KitUsageLimitOverridesEntity,
				{
					member_id: memberId,
					...config,
					updated_at: now,
					updated_by: by,
				},
				["member_id"],
			),
		);
	}

	private async resetOverride(memberId: string) {
		await this.db.write((manager) => manager.delete(KitUsageLimitOverridesEntity, { member_id: memberId }));
	}

	private async templateOverride(templateId: string): Promise<UsageLimitConfig | null> {
		const row = await this.db.read((manager) =>
			manager.findOneBy(KitUsageLimitTemplatesEntity, { template_id: templateId }),
		);
		return this.limitConfig(row);
	}

	/** 发送准入按会话条目反查模版覆盖；未上架或未设置的条目返回 null（不限量）。 */
	private async templateOverrideByEntry(entryId: string): Promise<UsageLimitConfig | null> {
		const row = await this.db.read((manager) =>
			manager
				.createQueryBuilder(KitUsageLimitTemplatesEntity, "o")
				.innerJoin(KitTemplateListingsEntity, "l", "l.template_id = o.template_id")
				.innerJoin(CatalogAgentsEntity, "c", "c.id = l.catalog_id")
				.where("c.id = :entryId AND c.deleted_at IS NULL", { entryId })
				.getOne(),
		);
		return this.limitConfig(row);
	}

	private async setTemplateOverride(templateId: string, config: UsageLimitConfig, by: string, now: string) {
		await this.db.write((manager) =>
			manager.upsert(
				KitUsageLimitTemplatesEntity,
				{
					template_id: templateId,
					...config,
					updated_at: now,
					updated_by: by,
				},
				["template_id"],
			),
		);
	}

	private async resetTemplateOverride(templateId: string) {
		await this.db.write((manager) => manager.delete(KitUsageLimitTemplatesEntity, { template_id: templateId }));
	}

	private async templateEntryId(templateId: string): Promise<string | null> {
		const row = await this.db.read((manager) =>
			manager
				.createQueryBuilder(KitTemplateListingsEntity, "l")
				.select("c.id", "entryId")
				.innerJoin(CatalogAgentsEntity, "c", "c.id = l.catalog_id")
				.where({ template_id: templateId })
				.getRawOne<{ entryId: string }>(),
		);
		return row?.entryId ?? null;
	}
}
