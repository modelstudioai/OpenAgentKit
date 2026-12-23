import { Controller, Inject } from "@nestjs/common";
import { MemberUsageLimitViewSchema } from "@openagentkit/sdk/protocol";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { usageLimitErrors } from "../../http/usage-limit-schemas.ts";
import { UsageLimitService } from "../../service/shared/usage/usage-limits.ts";
import { dailyWindowQuery } from "./staff-schemas.ts";

const getUsageLimitsRoute = defineRoute({
	access: { kind: "member" },
	method: "get",
	path: "/api/kit/usage-limits",
	tags: ["kit"],
	request: {
		query: z.object({ days: dailyWindowQuery, session_id: z.string().min(1).optional() }),
	},
	responses: {
		200: {
			description:
				"当前本地成员日月限额。daily 为最近 days 天逐日增量，缺省 30、最多 400。旧账按 UTC 保留，切换后按北京时间统计。tokens_status 为 incomplete 时仅含已确认小计。时长含已暂记部分，incomplete 标明仍有缺口。传入本人的 session_id 时同时返回 template_available。匿名与外部身份为 null。",
			content: { "application/json": { schema: z.object({ data: MemberUsageLimitViewSchema.nullable() }) } },
		},
		...usageLimitErrors,
		404: { ...usageLimitErrors[404], description: "会话不存在或当前成员不可见" },
	},
});

@Controller()
export class StaffUsageLimitsController {
	constructor(@Inject(UsageLimitService) private readonly usageLimits: UsageLimitService) {}

	/**
	 * 查询本地成员的 Token 与执行时长限额、当期及逐日用量，其他身份返回 null。
	 *
	 * @param request - 请求身份限定成员，可通过查询参数 `days` 指定逐日用量的天数，默认 30 天。
	 * @return 200，本地成员的 `data` 包含 Token 与运行时长限额、当日及逐日用量，匿名及外部身份的 `data` 为 `null`。
	 */
	@KitRoute(getUsageLimitsRoute)
	async getUsageLimits(@KitInput() request: KitRequest<typeof getUsageLimitsRoute>) {
		const { usageLimits } = this;
		const subjectId = request.identity.subjectId;
		const { days, session_id } = request.query;
		return request.json(
			{
				data: (await usageLimits.isMember(subjectId))
					? await usageLimits.member(subjectId, { dailyDays: days, sessionId: session_id })
					: null,
			},
			200,
		);
	}
}
