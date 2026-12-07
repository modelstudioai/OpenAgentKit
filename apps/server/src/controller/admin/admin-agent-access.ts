import { Controller, Inject } from "@nestjs/common";
import {
	AgentAccessDetailsSchema,
	AgentAccessPageSchema,
	AgentAccessPatchSchema,
	AgentAccessQuerySchema,
} from "@openagentkit/sdk/protocol";
import { requireAdmin } from "../../http/identity.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { AdminAgentAccessService } from "../../service/admin/catalog/agent-access.ts";

const errorResponse = {
	description: "请求无效、访问被拒绝或授权版本已变化",
	content: {
		"application/json": {
			schema: z.object({
				error: z.object({
					code: z.string(),
					message: z.string(),
					retryable: z.boolean(),
				}),
			}),
		},
	},
};
const errors = { 400: errorResponse, 401: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse };
const access = { kind: "admin" } as const;
const tags = ["admin"];
const params = z.object({ catalogEntryId: z.string().min(1).max(128) });
const details = {
	description: "目录条目的员工授权名单及版本",
	content: { "application/json": { schema: z.object({ data: AgentAccessDetailsSchema }) } },
};

const listAgentAccess = defineRoute({
	access,
	method: "get",
	path: "/api/admin/agent-access",
	tags,
	request: { query: AgentAccessQuerySchema },
	responses: {
		200: { description: "可配置授权的目录条目", content: { "application/json": { schema: AgentAccessPageSchema } } },
		...errors,
	},
});

const getAgentAccess = defineRoute({
	access,
	method: "get",
	path: "/api/admin/agent-access/{catalogEntryId}",
	tags,
	request: { params },
	responses: { 200: details, ...errors },
});

const patchAgentAccess = defineRoute({
	access,
	method: "patch",
	path: "/api/admin/agent-access/{catalogEntryId}",
	tags,
	request: {
		params,
		body: { required: true, content: { "application/json": { schema: AgentAccessPatchSchema } } },
	},
	responses: { 200: details, ...errors },
});

@Controller()
export class AdminAgentAccessController {
	constructor(@Inject(AdminAgentAccessService) private readonly agents: AdminAgentAccessService) {}

	@KitRoute(listAgentAccess)
	async list(@KitInput() request: KitRequest<typeof listAgentAccess>) {
		return request.json(await this.agents.list(request.query), 200);
	}

	@KitRoute(getAgentAccess)
	async get(@KitInput() request: KitRequest<typeof getAgentAccess>) {
		return request.json({ data: await this.agents.details(request.pathParam("catalogEntryId")) }, 200);
	}

	@KitRoute(patchAgentAccess)
	async patch(@KitInput() request: KitRequest<typeof patchAgentAccess>) {
		const admin = requireAdmin(request);
		return request.json(
			{ data: await this.agents.save(request.pathParam("catalogEntryId"), request.input, admin.subject) },
			200,
		);
	}
}
