import { Controller, Inject } from "@nestjs/common";
import { ClarificationResponseSchema, ClarificationStateSchema } from "@openagentkit/sdk/protocol";
import { ProtocolVersionHeadersSchema } from "../../http/protocol-header.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { KitSessionService } from "../../service/staff/kit-sessions.ts";

const error = {
	description: "澄清操作未通过会话授权、状态或 Provider 校验",
	content: {
		"application/json": {
			schema: z.object({ error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }) }),
		},
	},
};
const errors = { 400: error, 401: error, 403: error, 404: error, 409: error, 429: error, 502: error };
const path = "/api/kit/sessions/{sessionId}/clarifications";
const request = { headers: ProtocolVersionHeadersSchema, params: z.object({ sessionId: z.string() }) };
const list = defineRoute({
	access: { kind: "member" },
	method: "get",
	path,
	tags: ["kit"],
	request,
	responses: {
		200: {
			description: "当前等待用户回复的澄清请求",
			content: { "application/json": { schema: z.object({ data: ClarificationStateSchema }) } },
		},
		...errors,
	},
});
const response = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: "/api/kit/sessions/{sessionId}/clarifications/responses",
	tags: ["kit"],
	request: { ...request, body: { content: { "application/json": { schema: ClarificationResponseSchema } } } },
	responses: {
		202: {
			description: "答案已受理，后续执行以 Provider 事件为准",
			content: { "application/json": { schema: z.object({ data: z.object({ event_ids: z.array(z.string()) }) }) } },
		},
		...errors,
	},
});

@Controller()
export class ClarificationsController {
	constructor(@Inject(KitSessionService) private readonly sessions: KitSessionService) {}

	@KitRoute(list)
	async clarifications(@KitInput() req: KitRequest<typeof list>) {
		return req.json(
			{ data: await this.sessions.clarifications(req.identity.subjectId, req.pathParam("sessionId")) },
			200,
		);
	}

	@KitRoute(response)
	async submitClarification(@KitInput() req: KitRequest<typeof response>) {
		const data = await this.sessions.submitClarification(req.identity.subjectId, req.pathParam("sessionId"), req.input);
		return req.json({ data }, 202);
	}
}
