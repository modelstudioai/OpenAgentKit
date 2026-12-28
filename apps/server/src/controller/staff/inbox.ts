import { Controller, Inject } from "@nestjs/common";
import {
	InboxActionSchema,
	InboxSchema,
	InboxUpdateResponseSchema,
	SkydiveInputSchema,
	SkydiveResultSchema,
} from "@openagentkit/sdk/protocol";
import { ProtocolVersionHeadersSchema } from "../../http/protocol-header.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { KitSessionService } from "../../service/staff/kit-sessions.ts";

const path = "/api/kit/sessions/{sessionId}/inbox";
const request = { headers: ProtocolVersionHeadersSchema, params: z.object({ sessionId: z.string() }) };
const errors = {
	400: { description: "请求格式无效" },
	401: { description: "未登录" },
	403: { description: "不可使用" },
	404: { description: "消息不存在" },
	409: { description: "等待消息已变化" },
	502: { description: "无法核实队列" },
};
const list = defineRoute({
	method: "get",
	path,
	tags: ["kit"],
	access: { kind: "member" },
	request,
	responses: {
		200: { description: "当前等待队列", content: { "application/json": { schema: z.object({ data: InboxSchema }) } } },
		...errors,
	},
});
const update = defineRoute({
	method: "post",
	path,
	tags: ["kit"],
	access: { kind: "member" },
	request: { ...request, body: { content: { "application/json": { schema: InboxActionSchema } } } },
	responses: {
		200: {
			description: "队列操作已受理",
			content: { "application/json": { schema: z.object({ data: InboxUpdateResponseSchema }) } },
		},
		...errors,
	},
});
const sky = defineRoute({
	method: "post",
	path: "/api/kit/sessions/{sessionId}/skydive",
	tags: ["kit"],
	access: { kind: "member" },
	request: { ...request, body: { content: { "application/json": { schema: SkydiveInputSchema } } } },
	responses: {
		200: {
			description: "实时协作的模型结果",
			content: { "application/json": { schema: z.object({ data: SkydiveResultSchema }) } },
		},
		...errors,
	},
});
@Controller()
export class InboxController {
	constructor(@Inject(KitSessionService) private readonly sessions: KitSessionService) {}
	@KitRoute(sky)
	async skydive(@KitInput() req: KitRequest<typeof sky>) {
		return req.json(
			{ data: await this.sessions.skydive(req.identity.subjectId, req.pathParam("sessionId"), req.input, req.signal) },
			200,
		);
	}
	@KitRoute(list)
	async listInbox(@KitInput() req: KitRequest<typeof list>) {
		return req.json({ data: await this.sessions.inbox(req.identity.subjectId, req.pathParam("sessionId")) }, 200);
	}
	@KitRoute(update)
	async updateInbox(@KitInput() req: KitRequest<typeof update>) {
		const result = await this.sessions.inbox(req.identity.subjectId, req.pathParam("sessionId"), req.input);
		const unconfirmed = "turn_unconfirmed" in result && result.turn_unconfirmed === true;
		return req.json({ data: { accepted: true, ...(unconfirmed && { turn_unconfirmed: true }) } }, 200);
	}
}
