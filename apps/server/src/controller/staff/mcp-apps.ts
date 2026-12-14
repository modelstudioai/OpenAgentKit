import { Controller, Inject } from "@nestjs/common";
import { McpAppResourceSchema, McpAppToolInputSchema, McpAppToolResultSchema } from "@openagentkit/sdk/protocol";
import { ProtocolVersionHeadersSchema } from "../../http/protocol-header.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { McpAppsService } from "../../service/staff/mcp-apps.ts";

const path = "/api/kit/sessions/{sessionId}/mcp-apps/{callId}";
const requestSchema = {
	headers: ProtocolVersionHeadersSchema,
	params: z.object({ sessionId: z.string().min(1), callId: z.string().min(1).max(200) }),
};
const error = {
	description: "MCP App 调用失败",
	content: { "application/json": { schema: z.object({ error: z.object({ code: z.string(), message: z.string() }) }) } },
};
const errors = { 400: error, 401: error, 403: error, 404: error, 409: error, 428: error, 429: error, 502: error };

const resourceRoute = defineRoute({
	access: { kind: "member" },
	method: "get",
	path,
	tags: ["kit"],
	request: requestSchema,
	responses: {
		200: {
			description: "与成功 MCP 调用关联的界面 HTML、原始输入与结果",
			content: { "application/json": { schema: z.object({ data: McpAppResourceSchema }) } },
		},
		...errors,
	},
});
const callRoute = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: `${path}/tools`,
	tags: ["kit"],
	request: { ...requestSchema, body: { content: { "application/json": { schema: McpAppToolInputSchema } } } },
	responses: {
		200: {
			description: "远程 MCP 工具的一次调用结果",
			content: { "application/json": { schema: z.object({ data: McpAppToolResultSchema }) } },
		},
		...errors,
	},
});

@Controller()
export class McpAppsController {
	constructor(@Inject(McpAppsService) private readonly apps: McpAppsService) {}

	@KitRoute(resourceRoute)
	async resource(@KitInput() request: KitRequest<typeof resourceRoute>) {
		const { sessionId, callId } = request.params;
		const data = await this.apps.resource(request.identity.subjectId, sessionId, callId, request.signal);
		return request.json({ data }, 200);
	}

	@KitRoute(callRoute)
	async call(@KitInput() request: KitRequest<typeof callRoute>) {
		const { sessionId, callId } = request.params;
		const data = await this.apps.call(request.identity.subjectId, sessionId, callId, request.input, request.signal);
		return request.json({ data }, 200);
	}
}
