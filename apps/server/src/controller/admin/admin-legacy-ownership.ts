import { Controller, Inject } from "@nestjs/common";
import {
	LegacyAdminOwnershipApplySchema,
	LegacyAdminOwnershipPlanSchema,
	LegacyAdminOwnershipRequestSchema,
	LegacyAdminOwnershipViewSchema,
} from "@openagentkit/sdk/protocol";
import { requireAdmin } from "../../http/identity.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { LegacyAdminOwnershipService } from "../../service/admin/legacy-admin-ownership.ts";
import { adminErrors } from "./admin-schemas.ts";

const errors = {
	...adminErrors,
	403: { ...adminErrors[403], description: "令牌无效、调用者无写权限或接手账号不具备管理员资格" },
};

const plan = defineRoute({
	access: { kind: "admin" },
	method: "post",
	path: "/api/admin/legacy-ownership/plan",
	tags: ["admin"],
	request: { body: { required: true, content: { "application/json": { schema: LegacyAdminOwnershipRequestSchema } } } },
	responses: {
		200: {
			description: "旧管理主体的迁移范围和一次性确认令牌",
			content: { "application/json": { schema: z.object({ data: LegacyAdminOwnershipPlanSchema }) } },
		},
		...errors,
	},
});

const apply = defineRoute({
	access: { kind: "admin" },
	method: "post",
	path: "/api/admin/legacy-ownership/apply",
	tags: ["admin"],
	request: { body: { required: true, content: { "application/json": { schema: LegacyAdminOwnershipApplySchema } } } },
	responses: {
		200: {
			description: "迁移后的草稿、操作和历史审计范围",
			content: { "application/json": { schema: z.object({ data: LegacyAdminOwnershipViewSchema }) } },
		},
		...errors,
	},
});

@Controller()
export class AdminLegacyOwnershipController {
	constructor(@Inject(LegacyAdminOwnershipService) private readonly ownership: LegacyAdminOwnershipService) {}

	@KitRoute(plan)
	async plan(@KitInput() request: KitRequest<typeof plan>) {
		request.setHeader("Cache-Control", "no-store");
		const { subject } = requireAdmin(request);
		return request.json({
			data: await this.ownership.plan(request.input, {
				subject,
				memberId: request.adminSession?.memberId,
				keycloakSub: request.adminSession?.keycloakSub,
			}),
		});
	}

	@KitRoute(apply)
	async apply(@KitInput() request: KitRequest<typeof apply>) {
		request.setHeader("Cache-Control", "no-store");
		const { subject } = requireAdmin(request);
		return request.json({
			data: await this.ownership.apply(request.input, {
				subject,
				memberId: request.adminSession?.memberId,
				keycloakSub: request.adminSession?.keycloakSub,
			}),
		});
	}
}
