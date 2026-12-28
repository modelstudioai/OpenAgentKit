import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
	isProviderRunning,
	KitError,
	type LocalToolOutput,
	type MemberUsageLimitView,
	normalizeFunctionThread,
	type SessionDetail,
	type SessionEvent,
	SessionStatsSchema,
	SessionUsageSchema,
	type TemplateUsageLimitView,
	type TemplateUsageTrend,
	type ToolApprovalDecision,
	threadIdOf,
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
import { dayKey, dayResetAtFor, daysAgoKey, monthKey, resetAtFor } from "../../../utils/utc-dates.ts";
import { AuditService } from "../audit.ts";
import { MemberDirectoryService } from "../member-directory.ts";
import { SessionHistoryService } from "../session/session-history.ts";
import { SessionIndexService } from "../session/session-index.ts";
import { SessionRuntimeService } from "../session/session-runtime.ts";
import { QueueObservation } from "./queue-accounting.ts";
import { SessionUsageSnapshotService } from "./session-usage-snapshot.ts";
import {
	observation,
	UsageAccountingService,
	type UsageLimitRequest,
	type UsageLimitSession,
	type UsageObservation,
} from "./usage-accounting.ts";

interface Collection {
	observations: Map<string, { tokens: boolean; active_seconds: boolean }>;
	details: Map<string, GatewaySessionInfo>;
	deleted: Set<string>;
	/** 跨成员只读补采的累计值。准入时再按最新基线计算未入账增量。 */
	preview: Map<string, { values: UsageObservation; useLastKnown: boolean; queue?: QueueObservation }>;
	unconfirmed: Set<string>;
}
type Accepted = { event_ids: string[]; turn_unconfirmed?: boolean };
type DeliveryGuard = {
	assertCurrent: () => void;
	confirmed: (ids: string[]) => Promise<boolean>;
};
type DeliveryOrigin = {
	expectedTurnId?: string;
	expectedTurnBoundary?: string | null;
	expectedTurnInputId?: string;
	observedInput?: (latest: string) => string | undefined;
	unchanged: (pending?: ReadonlySet<string>) => boolean;
};
export type RecordSendTurn = () => void | Promise<void | (() => Promise<void>)>;
type Admission = {
	send: (startsTurn: boolean) => Promise<Accepted>;
	authorize?: () => Promise<void>;
	recordTurn?: RecordSendTurn;
	continuation?: boolean;
	delivery?: GatewaySendInput["delivery"];
	origin?: DeliveryOrigin;
	legacyKey?: string;
};
type UsageLimitTimingConfig = Partial<ServerConfig> & {
	usageLimitTiming?: { now?: () => Date; timeoutMs?: number };
};

/** 按受理月记录累计增量。首次成功采集只建立基线，不追溯历史，也不声称是 Provider 账单月份。 */
@Injectable()
export class UsageLimitService {
	private readonly now;
	private readonly timeoutMs;
	private readonly locks = new Map<string, Promise<unknown>>();
	/** 准入锁序恒为成员锁 → 条目锁，补采与合计判断按条目串行。 */
	private readonly templateLocks = new Map<string, Promise<unknown>>();

	constructor(
		@Inject(UsageAccountingService) private readonly accounting: UsageAccountingService,
		@Inject(MemberDirectoryService) private readonly members: MemberDirectoryService,
		@Inject(SessionIndexService) private readonly sessionIndex: SessionIndexService,
		@Inject(SessionUsageSnapshotService) private readonly snapshots: SessionUsageSnapshotService,
		@Inject(KIT_PROVIDER_GATEWAY) private readonly gateway: ProviderGateway,
		@Inject(SessionHistoryService) private readonly sessionHistory: SessionHistoryService,
		@Inject(AuditService) private readonly audit: AuditService,
		@Inject(KIT_EVENT_BUFFERS) private readonly buffers: EventBufferRegistry,
		@Inject(KIT_CONFIG) config: UsageLimitTimingConfig,
		@Inject(StoreDatabase) private readonly db: StoreDatabase,
		@Inject(SessionRuntimeService) private readonly runtime: SessionRuntimeService,
	) {
		this.now = config.usageLimitTiming?.now ?? (() => new Date());
		this.timeoutMs = config.usageLimitTiming?.timeoutMs ?? 15_000;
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
	private observationValues(info: Pick<SessionDetail, "usage" | "stats">) {
		const usage = SessionUsageSchema.safeParse(info.usage ?? {});
		const stats = SessionStatsSchema.safeParse(info.stats ?? {});
		return {
			...(usage.success ? { input_tokens: usage.data.input_tokens, output_tokens: usage.data.output_tokens } : {}),
			...(stats.success ? { active_seconds: stats.data.active_seconds } : {}),
		};
	}

	private metric(limit: number | null, used: number, available: boolean): UsageLimitMetricState {
		if (!available) return { limit, used: null, remaining: null, status: "unavailable" };
		return {
			limit,
			used,
			remaining: limit === null ? null : limit - used,
			status: limit !== null && used >= limit ? "exceeded" : "ok",
		};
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

	private assertAvailable(current: MemberUsageLimitView) {
		this.assertMemberMetric("tokens", "month", current.month, current.tokens, current.reset_at);
		this.assertMemberMetric("active_seconds", "month", current.month, current.active_seconds, current.reset_at);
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
			current.day_state.day,
			current.day_state.active_seconds,
			current.day_state.reset_at,
		);
	}

	/** 模版限额超限错误：月与日的明细键名、重置时间不同。 */
	private templateQuotaError(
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
			reset_at: period === "month" ? resetAtFor(periodKey) : dayResetAtFor(periodKey),
		};
		return new KitError("quota_exceeded", `${periodKey}${period === "month" ? " 月" : ""}该模版${unit}`, { details });
	}

	/** 模版限额仅在管理员设置覆盖时生效；用量不可确认时与成员限额同样拒发。 */
	private assertTemplateMetric(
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
		if (used >= limit) throw this.templateQuotaError(name, period, periodKey, limit, used);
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
		return this.locked(memberId, () => this.load(memberId, options.dailyDays));
	}

	setMember(memberId: string, config: UsageLimitConfig, by: string) {
		return this.locked(memberId, async () => {
			await this.requireMember(memberId);
			const parsed = UsageLimitConfigSchema.parse(config);
			this.assertPeriodOrder(parsed);
			await this.setOverride(memberId, parsed, by, this.now().toISOString());
			await this.audit.append({ subject: by, action: "usage_limits.member.set", target: memberId, detail: parsed });
			return this.load(memberId);
		});
	}

	resetMember(memberId: string, by: string) {
		return this.locked(memberId, async () => {
			await this.requireMember(memberId);
			await this.resetOverride(memberId);
			await this.audit.append({ subject: by, action: "usage_limits.member.reset", target: memberId });
			return this.load(memberId);
		});
	}

	async template(templateId: string) {
		return await this.templateView(templateId);
	}

	/** 模版用量逐日趋势：条目逐日账（模版限额账本启用后开始记录），零值补全到今天（UTC 日键）；
	 * templateId 为 null 时聚合全部模版条目。 */
	async templateDailyTrend(templateId: string | null, days: number): Promise<TemplateUsageTrend> {
		const at = this.now();
		const from = daysAgoKey(at, days - 1);
		const rows = new Map((await this.accounting.templateDailyUsage(templateId, from)).map((row) => [row.day, row]));
		const data = Array.from({ length: days }, (_, index) => {
			const day = daysAgoKey(at, days - 1 - index);
			const row = rows.get(day);
			return { day, tokens: row?.tokens ?? 0, active_seconds: row?.active_seconds ?? 0 };
		});
		return {
			days,
			from_day: from,
			to_day: dayKey(at),
			since_day: await this.accounting.templateDailySince(templateId),
			data,
		};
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
		send: Admission["send"],
		authorize?: () => Promise<void>,
		origin?: DeliveryOrigin,
	) {
		// Inbox 单独记账，不替换主消息的审批证明。同一客户端 ID 仍须跨两类发送查重。
		const id = input.clientMessageId ?? randomUUID();
		const message = `message:${id}`;
		const inbox = `inbox:${id}`;
		const payload: (string | null | undefined)[] = [input.delivery, input.text];
		if (origin?.expectedTurnId) payload.push(origin.expectedTurnId);
		if (origin?.expectedTurnBoundary !== undefined) payload.push(origin.expectedTurnBoundary);
		if (origin?.expectedTurnInputId !== undefined) payload.push(origin.expectedTurnInputId);
		return this.execute(
			sessionId,
			input.delivery ? inbox : message,
			createHash("sha256")
				.update(input.delivery ? JSON.stringify(payload) : input.text)
				.digest("hex"),
			{
				recordTurn,
				send,
				authorize,
				delivery: input.delivery,
				origin,
				legacyKey: input.delivery ? message : inbox,
			},
		);
	}

	private functionKeys(input: Pick<LocalToolOutput, "call_id" | "session_thread_id" | "request_event_id">) {
		const keyFor = (thread?: string) => {
			const identity = [thread, input.request_event_id, input.call_id];
			return `function:${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
		};
		// 新账本以显式主线程为唯一键；读取和锁内准入同时识别旧版缺省键。
		const thread = normalizeFunctionThread(input.session_thread_id);
		return { key: keyFor(thread), legacyKey: thread === "thrd_main" ? keyFor() : undefined };
	}

	async functionSubmission(
		sessionId: string,
		call: Pick<LocalToolOutput, "call_id" | "session_thread_id" | "request_event_id">,
	) {
		const { key, legacyKey } = this.functionKeys(call);
		return (await this.accounting.request(sessionId, key, legacyKey))?.status;
	}

	/** Function 结果会恢复同一轮。账本只保存身份摘要和值摘要，不持久化工具输出。 */
	runFunctionOutput(
		sessionId: string,
		output: LocalToolOutput,
		send: () => Promise<Accepted>,
		authorize: () => Promise<void>,
	) {
		const { key, legacyKey } = this.functionKeys(output);
		return this.execute(
			sessionId,
			key,
			createHash("sha256")
				.update(JSON.stringify([output.is_error, output.output]))
				.digest("hex"),
			{ send, authorize, continuation: true, legacyKey },
		);
	}

	async runApproval(
		sessionId: string,
		decision: ToolApprovalDecision,
		send: () => Promise<Accepted>,
		authorize?: () => Promise<void>,
		requestEventId?: string,
	) {
		if (decision.result === "deny") {
			await authorize?.();
			return send();
		}
		// 旧调用方未携带请求事件时，仍按可核实的主轮隔离重复的批次与调用 ID。
		const request = requestEventId ?? decision.request_event_id;
		const identity = request ? ["request", request] : await this.approvalTurn(sessionId);
		const key = identity
			? `approval-event:${createHash("sha256")
					.update(JSON.stringify([decision.batch_id, decision.call_id, ...identity]))
					.digest("hex")}`
			: `approval:${decision.batch_id}:${decision.call_id}`;
		return this.execute(sessionId, key, createHash("sha256").update(JSON.stringify(decision)).digest("hex"), {
			send,
			authorize,
			continuation: true,
		});
	}

	private async approvalTurn(sessionId: string) {
		const { events } = await this.history(sessionId);
		if (this.runtime.activeTurnId(events)) return ["turn", this.runtime.deliveryBoundary(events)];
	}

	private async locked<T>(memberId: string, work: () => Promise<T>): Promise<T> {
		const previous = this.locks.get(memberId) ?? Promise.resolve();
		const task = previous.catch(() => {}).then(work);
		this.locks.set(memberId, task);
		try {
			return await task;
		} finally {
			if (this.locks.get(memberId) === task) this.locks.delete(memberId);
		}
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

	private async bounded<T>(promise: Promise<T>, timeout = this.timeoutMs): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				promise,
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(new KitError("provider_error", "用量查询超时，请稍后重试", { retryable: true })),
						timeout,
					);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	}

	private async requireMember(memberId: string) {
		if (!(await this.members.findById(memberId))) throw new KitError("not_found", "成员不存在");
		return await this.accounting.prepare(memberId, this.now().toISOString());
	}

	private async readDetail(sessionId: string): Promise<{ info: GatewaySessionInfo | null; useLastKnown: boolean }> {
		const saved = await this.snapshots.get(sessionId);
		if (!saved?.deleted_at)
			return { info: await this.bounded(this.gateway.getSession(sessionId)), useLastKnown: false };
		return {
			info: {
				session_id: sessionId,
				status: "deleted",
				usage: {
					...(saved.input_tokens !== null ? { input_tokens: saved.input_tokens } : {}),
					...(saved.output_tokens !== null ? { output_tokens: saved.output_tokens } : {}),
				},
				stats: { ...(saved.active_seconds !== null ? { active_seconds: saved.active_seconds } : {}) },
			},
			useLastKnown: saved.finalized_at === null,
		};
	}

	private async laterInputs(row: UsageLimitSession) {
		if (!row.admission_month || row.admission_month >= monthKey(this.now())) return [];
		return this.accounting.laterInputs(row.session_id, resetAtFor(row.admission_month));
	}

	/** 旧回执按更早受理的主输入补证。只修改查询结果，模版预览不写他人回执。 */
	private async recoverQueueInput(
		sessionId: string,
		events: SessionEvent[],
		request: Pick<UsageLimitRequest, "request_key" | "previous_status" | "created_at">,
	) {
		if (!request.request_key.startsWith("inbox:")) return;
		const marker = JSON.parse(request.previous_status ?? "[]") as unknown[];
		if (typeof marker[0] !== "string" || typeof marker[1] !== "string" || !isProviderRunning(marker[1])) return;
		if (marker.length < 7) {
			const ids = await this.accounting.priorMessageIds(sessionId, request.created_at);
			const input = events.findLast(
				(event) => event.role === "user" && !threadIdOf(event) && event.event_id && ids.has(event.event_id),
			);
			if (input) {
				marker[6] = input.event_id;
				request.previous_status = JSON.stringify(marker);
			}
		}
		if (typeof marker[6] === "string") return { status: marker[0], input: marker[6] };
	}

	/** 部分历史把仍在 Inbox 的输入显示成 completed。结清与分月都必须排除实际等待项。 */
	private async deliveredEvents(
		sessionId: string,
		history: SessionEvent[],
		requests: Pick<UsageLimitRequest, "request_key" | "event_ids" | "previous_status">[],
	) {
		const { accepted, delivered: events } = QueueObservation.deliveryEvents(history, requests);
		const waiting = await this.bounded(this.sessionHistory.waitingInputs(sessionId, events, accepted)).catch(() => {
			throw new KitError("conflict", "无法确认排队任务是否已投递，请稍后重试", { retryable: true });
		});
		return {
			accepted,
			events: waiting?.size ? events.filter((event) => !event.event_id || !waiting.has(event.event_id)) : events,
		};
	}

	private async queueObservation(row: UsageLimitSession, info: GatewaySessionInfo) {
		const requests = await this.laterInputs(row);
		if (!requests.length) return;
		if (info.status === "deleted") return new QueueObservation(requests);
		const { events: history, latestStatus } = await this.history(row.session_id);
		const end =
			this.runtime.detailEnded(info) && this.runtime.eventEnded(latestStatus) ? latestStatus?.event_id : undefined;
		const { events, accepted } = await this.deliveredEvents(row.session_id, history, requests);
		const prior = new Map<string, string>();
		for (const request of requests) {
			const previous = await this.recoverQueueInput(row.session_id, events, request);
			if (previous) prior.set(previous.status, previous.input);
		}
		const progress = this.runtime.queueProgress(events, isProviderRunning(info.status), accepted, prior);
		return new QueueObservation(requests, {
			progress,
			events,
			end,
			delta: observation(row, this.observationValues(info)),
		});
	}

	/** 删除后只能取得累计值。仍可读取历史时，按成员锁内的最新基线结算跨月排队增量。 */
	async captureQueuedUsage(info: GatewaySessionInfo, deadline: number) {
		const initial = await this.accounting.session(info.session_id);
		if (!initial?.admission_month || initial.admission_month >= monthKey(this.now())) return;
		await this.locked(initial.member_id, async () => {
			const row = await this.accounting.session(info.session_id);
			if (!row) return;
			const queue = await this.queueObservation(row, info);
			if (!queue) return;
			if (queue.incomplete || Date.now() >= deadline)
				throw new KitError("conflict", "无法确认排队任务的最终用量，请稍后重新确认删除", { retryable: true });
			await this.accounting.observe(
				info.session_id,
				this.observationValues(info),
				this.now().toISOString(),
				false,
				queue,
			);
		});
	}

	private async collectSession(row: UsageLimitSession, result: Collection) {
		const sessionId = row.session_id;
		try {
			const { info, useLastKnown } = await this.readDetail(sessionId);
			if (!info) throw new Error("unavailable");
			if (info.status === "deleted") result.deleted.add(sessionId);
			const queue = await this.queueObservation(row, info);
			if (queue?.incomplete) {
				// 未确认换轮前不推进累计基线，之后从同一分界采集，并按确认日一次入账。
				result.unconfirmed.add(sessionId);
				result.observations.set(sessionId, { tokens: false, active_seconds: false });
				return;
			}
			const observed = await this.accounting.observe(
				sessionId,
				this.observationValues(info),
				this.now().toISOString(),
				useLastKnown,
				queue,
			);
			result.observations.set(sessionId, observed);
			result.details.set(sessionId, info);
		} catch {
			// 不回传 Provider 异常或将旧快照伪装成本次成功；迟到结果不会写入基线。
			// 远端暂不可读时，本机已受理的跨月任务仍需后续对账，普通新发不能清空基线。
			if ((await this.laterInputs(row)).length) result.unconfirmed.add(sessionId);
			result.observations.set(sessionId, { tokens: false, active_seconds: false });
		}
	}

	private async collect(
		memberId: string,
		include: (sessionId: string, month: string | null) => boolean | Promise<boolean> = () => true,
		result: Collection = {
			observations: new Map(),
			details: new Map(),
			deleted: new Set(),
			preview: new Map(),
			unconfirmed: new Set(),
		},
	): Promise<Collection> {
		const rows = [];
		for (const row of await this.accounting.sessions(memberId)) {
			if (!result.observations.has(row.session_id) && (await include(row.session_id, row.admission_month))) {
				rows.push(row);
			}
		}
		// 自有基线只在成员锁内写入；普通用量列表的后台刷新不会覆盖它。
		for (let offset = 0; offset < rows.length; offset += 4) {
			await Promise.all(rows.slice(offset, offset + 4).map((row) => this.collectSession(row, result)));
		}
		return result;
	}

	private async collectAdmission(memberId: string, sessionId: string, month: string, result?: Collection) {
		const limited = this.hasUsageLimits(await this.limitsFor(memberId));
		const requests = await this.accounting.pending(memberId);
		const pending = new Set(requests.map((request) => request.session_id));
		const relevant = limited ? await this.accounting.admissionSessions(month, { memberId }) : [];
		const current = new Set(relevant.map((row) => row.session_id));
		// 不限量也采集目标基线，但不等待无关历史。启用限额时核对本月用量及尚未结束的旧轮。
		// 已删除会话使用本地用量，终态可解除旧请求对其他会话的保护。
		const collected = await this.collect(
			memberId,
			async (id) =>
				id === sessionId ||
				current.has(id) ||
				(limited && pending.has(id)) ||
				(pending.has(id) && Boolean((await this.snapshots.get(id))?.deleted_at)),
			result,
		);
		for (const request of requests) {
			if (collected.deleted.has(request.session_id))
				await this.accounting.settle(request.session_id, request.request_key);
		}
		return collected;
	}

	/** 跨成员只读补采：不入账、不写他人基线，未入账增量记入 preview 供共享模版限额合计。 */
	private async previewTemplateSessions(rows: UsageLimitSession[], collected: Collection) {
		const pending = rows.filter((row) => !collected.observations.has(row.session_id));
		for (let offset = 0; offset < pending.length; offset += 4) {
			await Promise.all(
				pending.slice(offset, offset + 4).map(async (row) => {
					try {
						const { info, useLastKnown } = await this.readDetail(row.session_id);
						if (!info) throw new Error("unavailable");
						const queue = await this.queueObservation(row, info);
						if (queue?.incomplete) throw new Error("unavailable");
						collected.preview.set(row.session_id, { values: this.observationValues(info), useLastKnown, queue });
					} catch {
						// 不回传 Provider 异常，也不把旧账本值伪装成本次读取成功。
						collected.observations.set(row.session_id, { tokens: false, active_seconds: false });
					}
				}),
			);
		}
	}

	private async view(
		memberId: string,
		started: string,
		collected: Collection,
		month = monthKey(this.now()),
		targetSession?: string,
		dailyDays = 30,
	): Promise<MemberUsageLimitView> {
		const limits = await this.limitsFor(memberId);
		const used = await this.accounting.totals(memberId, month);
		// 历史月份的不可读会话不会污染本月；复用它发送时仍须确认本次基线。
		const relevant = (await this.accounting.sessions(memberId)).filter(
			(row) =>
				row.admission_month === month || row.session_id === targetSession || collected.unconfirmed.has(row.session_id),
		);
		const tokensAvailable = relevant.every((row) => collected.observations.get(row.session_id)?.tokens);
		const secondsAvailable = relevant.every((row) => collected.observations.get(row.session_id)?.active_seconds);
		// 每日用量窗口（默认近 30 天，含今天 UTC 日键升序、零值补全）；增量已由 observe 归因到采集确认日。
		const at = this.now();
		const dailyMap = new Map(
			(await this.accounting.dailyUsage(memberId, daysAgoKey(at, dailyDays - 1))).map((row) => [row.day, row]),
		);
		const daily = Array.from({ length: dailyDays }, (_, index) => {
			const day = daysAgoKey(at, dailyDays - 1 - index);
			const row = dailyMap.get(day);
			return {
				day,
				tokens: row?.tokens ?? 0,
				active_seconds: row?.active_seconds ?? 0,
			};
		});
		// 只有本次累计读数不可用才影响日账。月度分界缺失不影响已核实的采集日增量。
		const day = dayKey(at);
		const dayUsed = await this.accounting.memberDayTotals(memberId, day);
		return {
			member_id: memberId,
			month,
			reset_at: resetAtFor(month),
			limits,
			override: await this.override(memberId),
			tokens: this.metric(limits.monthly_tokens, used.tokens, tokensAvailable && !used.tokens_unknown),
			active_seconds: this.metric(
				limits.monthly_active_seconds,
				used.active_seconds,
				secondsAvailable && !used.active_seconds_unknown,
			),
			day_state: {
				day,
				reset_at: dayResetAtFor(day),
				tokens: this.metric(limits.daily_tokens, dayUsed.tokens, tokensAvailable),
				active_seconds: this.metric(limits.daily_active_seconds, dayUsed.active_seconds, secondsAvailable),
			},
			accounting_started_at: started,
			daily,
			...(tokensAvailable || secondsAvailable ? { refreshed_at: this.now().toISOString() } : {}),
		};
	}

	/** 共享模版准入合计：条目月账 + 条目日账 + 全部未入账预览增量（增量按采集确认日归入当日）。 */
	private async templateAdmissionTotals(
		entryId: string,
		month: string,
		rows: UsageLimitSession[],
		collected: Collection,
	) {
		const monthTotals = await this.accounting.agentTotals(entryId, month);
		const day = dayKey(this.now());
		const dayTotals = await this.accounting.agentDayTotals(entryId, day);
		const totals = {
			dayKey: day,
			tokens: monthTotals.tokens,
			seconds: monthTotals.active_seconds,
			dayTokens: dayTotals.tokens,
			daySeconds: dayTotals.active_seconds,
			tokensAvailable: true,
			secondsAvailable: true,
			monthTokensKnown: true,
			monthSecondsKnown: true,
		};
		for (const row of rows) {
			const snapshot = collected.preview.get(row.session_id);
			const preview = snapshot && this.accounting.previewDelta(row, month, snapshot);
			const available = preview?.available ?? collected.observations.get(row.session_id);
			totals.tokensAvailable = totals.tokensAvailable && (available?.tokens ?? false);
			totals.secondsAvailable = totals.secondsAvailable && (available?.active_seconds ?? false);
			if (preview) {
				totals.tokens += preview.tokenDelta;
				totals.seconds += preview.secondsDelta;
				totals.dayTokens += preview.dayTokenDelta;
				totals.daySeconds += preview.daySecondsDelta;
				totals.monthTokensKnown &&= preview.monthly.tokens;
				totals.monthSecondsKnown &&= preview.monthly.active_seconds;
			}
		}
		return {
			...totals,
			// 月账未知标记与会话读取失败都会让合计不可信；日账无标记，只受读取失败影响。
			monthTokensUnknown: monthTotals.tokens_unknown !== 0 || !totals.tokensAvailable || !totals.monthTokensKnown,
			monthSecondsUnknown:
				monthTotals.active_seconds_unknown !== 0 || !totals.secondsAvailable || !totals.monthSecondsKnown,
			dayTokensUnknown: !totals.tokensAvailable,
			daySecondsUnknown: !totals.secondsAvailable,
		};
	}

	/** 条目锁内的准入判断：先只读补采清单里尚未读取的会话，再按账本 + 未入账增量做共享限额检查。 */
	private async admitTemplate(entryId: string, month: string, collected: Collection, override: UsageLimitConfig) {
		const scope = { entryId, daily: override.daily_tokens !== null || override.daily_active_seconds !== null };
		const rows = await this.accounting.admissionSessions(month, scope);
		await this.previewTemplateSessions(rows, collected);
		// 等待 Provider 期间另一成员可能已完成入账。基线与日月合计一起重读，避免重复叠加同一段增量。
		const totals = await this.db.transaction(async () =>
			this.templateAdmissionTotals(entryId, month, await this.accounting.admissionSessions(month, scope), collected),
		);
		this.assertTemplateMetric(
			"tokens",
			"month",
			month,
			override.monthly_tokens,
			totals.tokens,
			totals.monthTokensUnknown,
		);
		this.assertTemplateMetric(
			"active_seconds",
			"month",
			month,
			override.monthly_active_seconds,
			totals.seconds,
			totals.monthSecondsUnknown,
		);
		// 日账无未知标记；本月相关会话读取失败时今日合计可能缺增量，按不可确认拒发。
		this.assertTemplateMetric(
			"tokens",
			"day",
			totals.dayKey,
			override.daily_tokens,
			totals.dayTokens,
			totals.dayTokensUnknown,
		);
		this.assertTemplateMetric(
			"active_seconds",
			"day",
			totals.dayKey,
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
		const override = await this.templateOverride(templateId);
		const limits = override ?? {
			monthly_tokens: null,
			monthly_active_seconds: null,
			daily_tokens: null,
			daily_active_seconds: null,
		};
		const month = monthKey(this.now());
		const entryId = await this.templateEntryId(templateId);
		const used = entryId
			? await this.accounting.agentTotals(entryId, month)
			: { tokens: 0, active_seconds: 0, tokens_unknown: 0, active_seconds_unknown: 0 };
		const day = dayKey(this.now());
		const dayUsed = entryId ? await this.accounting.agentDayTotals(entryId, day) : { tokens: 0, active_seconds: 0 };
		return {
			template_id: templateId,
			month,
			reset_at: resetAtFor(month),
			limits,
			override,
			tokens: this.metric(limits.monthly_tokens, used.tokens, Boolean(entryId) && !used.tokens_unknown),
			active_seconds: this.metric(
				limits.monthly_active_seconds,
				used.active_seconds,
				Boolean(entryId) && !used.active_seconds_unknown,
			),
			day_state: {
				day,
				reset_at: dayResetAtFor(day),
				tokens: this.metric(limits.daily_tokens, dayUsed.tokens, Boolean(entryId)),
				active_seconds: this.metric(limits.daily_active_seconds, dayUsed.active_seconds, Boolean(entryId)),
			},
			...(entryId ? { refreshed_at: this.now().toISOString() } : {}),
		};
	}

	private async history(sessionId: string, timeout = this.timeoutMs) {
		const controller = new AbortController();
		// 其他会话可能没有活跃 pump；一次性读取不得向共享注册表遗留空缓冲。
		const registry = this.buffers.get(sessionId) ? this.buffers : createEventBufferRegistry();
		try {
			return await this.bounded(
				this.sessionHistory.readApprovalSnapshot(sessionId, registry, controller.signal),
				timeout,
			);
		} finally {
			controller.abort();
		}
	}

	private replay(previous: UsageLimitRequest | undefined, hash: string): Accepted | undefined {
		if (!previous) return undefined;
		if (previous.request_hash !== hash) throw new KitError("conflict", "请求标识已用于其他内容，请重新发送");
		if (previous.event_ids && ["accepted", "settled"].includes(previous.status)) {
			const marker = JSON.parse(previous.previous_status ?? "[]") as unknown[];
			return {
				event_ids: JSON.parse(previous.event_ids) as string[],
				...((marker[7] === "turn_unconfirmed" || marker[8] === true) && { turn_unconfirmed: true }),
			};
		}
		throw this.uncertainSendError();
	}

	/** POST 成功只代表受理。必须出现较新的主会话结束状态，才允许下一轮消费。 */
	private async confirmFinished(request: UsageLimitRequest, collected: Collection) {
		if (!this.runtime.detailEnded(collected.details.get(request.session_id)))
			throw new KitError("conflict", "上一轮执行尚未结束，请等待或中断后重试", { retryable: true });
		const { events: history, latestStatus } = await this.history(request.session_id);
		const events = request.request_key.startsWith("inbox:")
			? (await this.deliveredEvents(request.session_id, history, [request])).events
			: history;
		await this.recoverQueueInput(request.session_id, events, request);
		if (!this.runtime.requestFinished(events, latestStatus, request, this.buffers.get(request.session_id)))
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
		return await this.view(memberId, started, await this.collect(memberId), monthKey(this.now()), undefined, dailyDays);
	}

	private async submitAuthorized(
		send: (guard?: DeliveryGuard) => Promise<Accepted>,
		authorize: () => Promise<DeliveryGuard | undefined>,
		rollback?: (() => Promise<void>) | void,
	) {
		let guard: DeliveryGuard | undefined;
		try {
			guard = await authorize();
			// 这是最后一次本地核对。直到调用 Gateway 前不能再让出执行权。
			guard?.assertCurrent();
		} catch (error) {
			// 尚未提交给 Provider，回滚本次受理记录并保留原鉴权错误。
			await rollback?.();
			throw error;
		}
		return send(guard);
	}

	private async acknowledge(result: Accepted, guard?: DeliveryGuard) {
		return guard && !(await guard.confirmed(result.event_ids)) ? { ...result, turn_unconfirmed: true } : result;
	}

	private async finishSend(
		sessionId: string,
		key: string,
		send: () => Promise<Accepted>,
		reject: () => Promise<void>,
		guard?: DeliveryGuard,
		marker?: string | null,
	) {
		try {
			const result = await this.acknowledge(await this.bounded(send()), guard);
			await this.accounting.accepted(sessionId, key, result.event_ids, result.turn_unconfirmed ? marker : undefined);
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
		return (continuation && (await this.accounting.session(sessionId))?.admission_month) || monthKey(at);
	}

	private async assertNoUncertain(memberId: string) {
		if ((await this.accounting.pending(memberId)).some((request) => request.status !== "accepted"))
			throw this.uncertainSendError();
	}

	private activeDelivery(info: GatewaySessionInfo | null | undefined) {
		if (info?.status === "running") return true;
		if (info?.status === "idle" && this.runtime.detailEnded(info)) return false;
		throw new KitError("conflict", "无法确认当前回合是否可接收消息，请刷新会话后重试", { retryable: true });
	}

	private deliveryCursor(sessionId: string) {
		const buffer = this.buffers.get(sessionId);
		return buffer && { epoch: buffer.epoch, sequence: buffer.sequence };
	}

	private async deliveryTarget(
		sessionId: string,
		cursor?: { epoch: string; sequence: number },
		origin?: DeliveryOrigin,
	) {
		const conflict = () =>
			new KitError("conflict", "当前回合已变化或无法确认，消息未发送，请核对后重试", { retryable: true });
		const snapshot = async (receipt?: string[]) => {
			const timeout = receipt ? Math.min(this.timeoutMs, 1500) : this.timeoutMs;
			const { events, latestStatus } = await this.history(sessionId, timeout).catch(() => {
				throw conflict();
			});
			const pending = await this.bounded(
				receipt ? this.sessionHistory.inboxIds(sessionId) : this.sessionHistory.waitingInputs(sessionId, events),
				timeout,
			).catch(() => {
				throw conflict();
			});
			// 对刚转为引导的原等待项，Provider 可能仍返回 next_turn。仅在核对原主输入时排除该回执。
			const excluded = receipt ? new Set([...(pending ?? []), ...receipt]) : pending;
			const delivered = excluded?.size
				? events.filter(
						(event) =>
							event.type !== "message" || event.role !== "user" || !event.event_id || !excluded.has(event.event_id),
					)
				: events;
			if (
				origin &&
				!this.runtime.matchesTurn(
					delivered,
					origin.expectedTurnId,
					origin.expectedTurnBoundary,
					origin.expectedTurnInputId,
					origin.observedInput,
				)
			)
				throw conflict();
			return {
				pending,
				notDelivered:
					receipt &&
					events.some(
						(event) =>
							event.event_id &&
							receipt.includes(event.event_id) &&
							(event.metadata?.ma_delivery === "pending" || event.metadata?.ma_delivery === "canceled"),
					),
				boundary: this.runtime.deliveryBoundary(events),
				ended: latestStatus && this.runtime.eventEnded(latestStatus),
				marker: this.runtime.statusMarker(latestStatus, this.buffers.get(sessionId), delivered),
			};
		};
		const before = await snapshot();
		const unchanged = (pending?: ReadonlySet<string>) =>
			(!origin || origin.unchanged(pending)) && !this.runtime.crossedTurn(cursor, this.buffers.get(sessionId));
		return {
			marker: before.marker,
			check: async (active: boolean, authorize?: () => Promise<void>) => {
				const info = await this.bounded(this.gateway.getSession(sessionId));
				if (this.activeDelivery(info) !== active || before.ended === active || (origin?.expectedTurnId && !active))
					throw conflict();
				const after = await snapshot();
				if (after.ended === active || before.boundary !== after.boundary) throw conflict();
				// 远端核对期间可能关掉引导或结束协作。最后一次权限读取后只同步检查本地轮次。
				await authorize?.();
				return {
					assertCurrent: () => {
						if (!unchanged(after.pending)) throw conflict();
					},
					confirmed: async (ids: string[]) => {
						if (!origin || !active) return true;
						// POST 后只能核对，不能撤回、重投或把成功回执改报成“未发送”。
						try {
							if (!unchanged(after.pending)) return false;
							// 注入回显可能晚于 202。额外核对远端详情，避免历史仍停在旧 running 时误认同轮。
							const [seen, detail] = await Promise.all([
								snapshot(ids),
								this.bounded(this.gateway.getSession(sessionId), Math.min(this.timeoutMs, 1500)),
							]);
							return (
								detail?.status === "running" &&
								!seen.ended &&
								!seen.notDelivered &&
								seen.boundary === before.boundary &&
								!ids.some((id) => seen.pending?.has(id)) &&
								unchanged(after.pending)
							);
						} catch {
							return false;
						}
					},
				};
			},
		};
	}

	async confirmInboxAction(memberId: string, sessionId: string, eventId: string, action: "withdraw" | "steer") {
		// 上游操作已成功，补证失败只保留原有的保守核对，不能让调用者误以为应重发。
		await this.locked(memberId, () => this.accounting.confirmInboxAction(memberId, sessionId, eventId, action)).catch(
			() => {},
		);
	}

	/** 等待项已受理，转引导只复核原轮和权限，不重复预留 Turn 或计量。 */
	async verifyQueuedSteer(sessionId: string, authorize: () => Promise<void>, origin?: DeliveryOrigin) {
		const target = await this.deliveryTarget(sessionId, this.deliveryCursor(sessionId), origin);
		const active = this.activeDelivery(await this.bounded(this.gateway.getSession(sessionId)));
		await authorize();
		return target.check(active, authorize);
	}

	/** 运行中引导续用原轮，排队预留新轮但不替换活动轮。无活动轮时两者都按新轮处理。 */
	private admission(
		input: Admission,
		target?: Awaited<ReturnType<UsageLimitService["deliveryTarget"]>>,
		info?: GatewaySessionInfo | null,
	) {
		const active = input.delivery ? this.activeDelivery(info) : false;
		const continuation = input.continuation ?? (active && input.delivery === "steer");
		return {
			continuation,
			queued: active && input.delivery === "next_turn",
			recordTurn: continuation ? undefined : input.recordTurn,
			send: () => input.send(!active),
			beforePost: async () => {
				await input.authorize?.();
				return target?.check(active, input.authorize);
			},
		};
	}

	private async execute(sessionId: string, key: string, hash: string, input: Admission): Promise<Accepted> {
		const { authorize, delivery, legacyKey } = input;
		// 排队等待成员锁期间也可能换轮。只取本地位置，幂等回读不依赖任何 Provider 查询。
		const cursor = delivery && this.deliveryCursor(sessionId);
		const local = await this.sessionIndex.get(sessionId);
		if (local?.purpose !== "experience" || !(await this.members.findById(local.subject_id))) {
			await authorize?.();
			const target = delivery ? await this.deliveryTarget(sessionId, cursor, input.origin) : undefined;
			const info = delivery ? await this.bounded(this.gateway.getSession(sessionId)) : undefined;
			const { recordTurn, beforePost, send } = this.admission(input, target, info);
			const rollbackTurn = await recordTurn?.();
			return this.submitAuthorized(async (guard) => this.acknowledge(await send(), guard), beforePost, rollbackTurn);
		}
		return this.locked(local.subject_id, async () => {
			const existing = this.replay(await this.accounting.request(sessionId, key, legacyKey), hash);
			if (existing) return existing;
			const started = await this.requireMember(local.subject_id);
			// 先在成员锁内核实目标会话，再按同一判定选择准入月份、Turn 预留和实时登记。
			const turn = delivery ? await this.deliveryTarget(sessionId, cursor, input.origin) : undefined;
			const target = delivery ? await this.collect(local.subject_id, (id) => id === sessionId) : undefined;
			const { continuation, queued, recordTurn, beforePost, send } = this.admission(
				input,
				turn,
				target?.details.get(sessionId),
			);
			const collected = await this.collectAdmission(
				local.subject_id,
				sessionId,
				await this.admissionMonth(sessionId, continuation),
				target,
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
				);
				if (queued)
					throw new KitError("conflict", "当前会话启用了用量限制，请等待本轮结束后发送", {
						details: { reason: "inbox_turn_running" },
						retryable: true,
					});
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
				previousStatus = turn?.marker ?? (await this.optionalStatusMarker(sessionId));
			}
			// 读取失败不会挡未启用的维度；已有结果不明的请求始终不能自动重发。
			await this.assertNoUncertain(local.subject_id);
			// 全局政策可能在网络采集期间变更；使用真正发送前的有效政策，不缓存旧的不限量配置。
			if (this.hasUsageLimits(await this.limitsFor(local.subject_id)) && !executionChecked) await checkExecution();
			// 此同步检查是准入点；之后才记受理账本，不在记账后因政策变更追溯拒绝。
			const admittedAt = this.now();
			const admittedMonth = await this.admissionMonth(sessionId, continuation, admittedAt);
			this.assertAvailable(await this.view(local.subject_id, started, collected, admittedMonth, sessionId));
			await this.assertTemplateAdmission(local.catalog_entry_id, admittedMonth, collected);
			await authorize?.();
			if (delivery === "steer" && continuation && previousStatus) {
				// 限量检查只记录状态。引导须保留原主输入，以区分跨轮复用的运行状态 ID。
				const marker = JSON.parse(turn?.marker ?? previousStatus) as unknown[];
				marker[7] = "steer";
				previousStatus = JSON.stringify(marker);
			}
			const { reject, rollbackTurn } = await this.db.transaction(async () => {
				const rollbackTurn = await recordTurn?.();
				const reject = await this.accounting.begin({
					sessionId,
					memberId: local.subject_id,
					key,
					hash,
					month: monthKey(admittedAt),
					previousStatus,
					now: admittedAt.toISOString(),
					// 排队切轮未确认期间也可受理不限量的普通新轮。保留原账期与累计基线，
					// 依据已受理回执在证据齐全后一次分摊；新轮仍独立登记 Turn。
					continuation: continuation || queued || collected.unconfirmed.has(sessionId),
					available: collected.observations.get(sessionId) ?? { tokens: false, active_seconds: false },
				});
				return { reject, rollbackTurn };
			});
			return this.submitAuthorized(
				(guard) => this.finishSend(sessionId, key, send, reject, guard, previousStatus),
				beforePost,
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
