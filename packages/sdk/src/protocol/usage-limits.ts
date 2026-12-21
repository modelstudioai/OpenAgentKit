import { z } from "zod";

/** 成员/模版限额；月与日两个周期独立设置，null 表示不限量，0 表示不允许新增消耗。 */
export const UsageLimitConfigSchema = z.object({
	monthly_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
	monthly_active_seconds: z.number().finite().nonnegative().nullable(),
	daily_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().default(null),
	daily_active_seconds: z.number().finite().nonnegative().nullable().default(null),
});
export type UsageLimitConfig = z.infer<typeof UsageLimitConfigSchema>;

export const UsageLimitPolicySchema = z.object({
	limits: UsageLimitConfigSchema,
	updated_at: z.string().optional(),
	updated_by: z.string().optional(),
});
export type UsageLimitPolicy = z.infer<typeof UsageLimitPolicySchema>;

const metricState = z.object({
	limit: z.number().finite().nonnegative().nullable(),
	used: z.number().finite().nonnegative().nullable(),
	remaining: z.number().finite().nullable(),
	status: z.enum(["ok", "exceeded", "unavailable"]),
});
export const UsageLimitMetricStateSchema = metricState.extend({
	/** 已包含在 used 中、按原请求受理期暂记的秒数。 */
	provisional_seconds: z.number().finite().nonnegative().optional(),
	/** 仍有缺失的执行时长，used 仅为已入账小计。是否达到限额以 status 为准。 */
	incomplete: z.boolean().optional(),
});
export type UsageLimitMetricState = z.infer<typeof UsageLimitMetricStateSchema>;

/** 旧服务不返回口径字段，按 UTC 日月解释。切换点为北京时间零点的绝对时间。 */
export const accountingFields = {
	accounting_version: z.enum(["legacy", "event_v1"]).optional(),
	cutover_at: z.string().optional(),
	time_zone: z.enum(["UTC", "Asia/Shanghai"]).optional(),
};

/** incomplete 时 tokens 仅为已确认小计；不能将 0 解读为当日没有消耗。 */
export const dailyTokensStatus = z.enum(["legacy", "complete", "incomplete"]).optional();

/** 今日限额状态；limits 取自同一配置的 daily_* 字段。 */
export const UsageLimitDayStateSchema = z.object({
	day: z.string(),
	reset_at: z.string(),
	tokens: metricState,
	active_seconds: UsageLimitMetricStateSchema,
});
export type UsageLimitDayState = z.infer<typeof UsageLimitDayStateSchema>;

/** 切换后按北京时间计量，Token 按模型调用结束时间，新时长按实际运行区间，旧账与差值暂记按受理时间。 */
export const MemberUsageLimitViewSchema = z.object({
	...accountingFields,
	member_id: z.string(),
	/** 指定 session_id 时校验该会话对应的共享模版额度，不返回其他成员用量。 */
	template_available: z.boolean().optional(),
	month: z.string(),
	reset_at: z.string(),
	limits: UsageLimitConfigSchema,
	override: UsageLimitConfigSchema.nullable(),
	tokens: metricState,
	active_seconds: UsageLimitMetricStateSchema,
	day_state: UsageLimitDayStateSchema,
	accounting_started_at: z.string(),
	refreshed_at: z.string().optional(),
	/** 默认近 30 天（含今天，日键升序）；历史 UTC 日账保留旧口径。 */
	daily: z.array(
		z.object({
			day: z.string(),
			tokens: z.number().int().nonnegative(),
			tokens_status: dailyTokensStatus,
			active_seconds: z.number().finite().nonnegative(),
		}),
	),
});
export type MemberUsageLimitView = z.infer<typeof MemberUsageLimitViewSchema>;

/** 模版限额视图：只统计从该模版上架条目发起的会话；未设置覆盖时不限量。 */
export const TemplateUsageLimitViewSchema = z.object({
	...accountingFields,
	template_id: z.string(),
	month: z.string(),
	reset_at: z.string(),
	limits: UsageLimitConfigSchema,
	override: UsageLimitConfigSchema.nullable(),
	tokens: metricState,
	active_seconds: UsageLimitMetricStateSchema,
	day_state: UsageLimitDayStateSchema,
	refreshed_at: z.string().optional(),
});
export type TemplateUsageLimitView = z.infer<typeof TemplateUsageLimitViewSchema>;
