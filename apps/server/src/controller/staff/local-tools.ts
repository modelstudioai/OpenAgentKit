import { Controller, Inject } from "@nestjs/common";
import { LocalToolOutputSchema, LocalToolStateSchema, LocalToolUpdateSchema } from "@openagentkit/sdk/protocol";
import { ProtocolVersionHeadersSchema } from "../../http/protocol-header.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { KitSessionService } from "../../service/staff/kit-sessions.ts";

const error = {
	description: "本地工具操作未通过会话授权、状态或 Provider 校验",
	content: {
		"application/json": {
			schema: z.object({ error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }) }),
		},
	},
};
const errors = { 400: error, 401: error, 403: error, 404: error, 409: error, 429: error, 502: error };
const path = "/api/kit/sessions/{sessionId}/local-tools";
const request = { headers: ProtocolVersionHeadersSchema, params: z.object({ sessionId: z.string() }) };
const responses = {
	200: {
		description: "会话中已注册的本地 Function 与当前待办",
		content: { "application/json": { schema: z.object({ data: LocalToolStateSchema }) } },
	},
	...errors,
};

const list = defineRoute({ access: { kind: "member" }, method: "get", path, tags: ["kit"], request, responses });
const update = defineRoute({
	access: { kind: "member" },
	method: "put",
	path,
	tags: ["kit"],
	request: { ...request, body: { content: { "application/json": { schema: LocalToolUpdateSchema } } } },
	responses,
});
const output = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: "/api/kit/sessions/{sessionId}/local-tools/outputs",
	tags: ["kit"],
	request: { ...request, body: { content: { "application/json": { schema: LocalToolOutputSchema } } } },
	responses: {
		202: {
			description: "回填已受理，后续执行以 Provider 事件为准",
			content: { "application/json": { schema: z.object({ data: z.object({ event_ids: z.array(z.string()) }) }) } },
		},
		...errors,
	},
});

@Controller()
export class LocalToolsController {
	constructor(@Inject(KitSessionService) private readonly sessions: KitSessionService) {}

	/** 读取本人可使用会话的本地工具与待办。 */
	@KitRoute(list)
	async listLocalTools(@KitInput() req: KitRequest<typeof list>) {
		const data = await this.sessions.localTools(req.identity.subjectId, req.pathParam("sessionId"));
		return req.json({ data }, 200);
	}

	/** 在会话空闲时替换本地工具声明，空数组表示撤销。 */
	@KitRoute(update)
	async updateLocalTools(@KitInput() req: KitRequest<typeof update>) {
		const data = await this.sessions.updateLocalTools(req.identity.subjectId, req.pathParam("sessionId"), req.input);
		return req.json({ data }, 200);
	}

	/** 按原请求事件、调用和线程身份回填一次本地执行结果。 */
	@KitRoute(output)
	async submitLocalToolOutput(@KitInput() req: KitRequest<typeof output>) {
		const data = await this.sessions.submitLocalToolOutput(
			req.identity.subjectId,
			req.pathParam("sessionId"),
			req.input,
		);
		return req.json({ data }, 202);
	}
}
