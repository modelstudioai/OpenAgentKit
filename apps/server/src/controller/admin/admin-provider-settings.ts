import { Controller, Inject } from "@nestjs/common";
import { requireAdmin } from "../../http/identity.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { ProviderSettingsService } from "../../service/shared/provider-settings.ts";
import { adminErrors as errors } from "./admin-schemas.ts";

const ProviderSettingsViewSchema = z.object({
	gateway: z.enum(["sdk", "mock"]),
	source: z.enum(["override", "env", "none"]),
	baseUrl: z.string().optional(),
	workspaceId: z.string().optional(),
	hasApiKey: z.boolean(),
	apiKeyMasked: z.string().optional(),
	updatedAt: z.string().optional(),
	updatedBy: z.string().optional(),
});

const ProviderSettingsUpdateSchema = z.object({
	baseUrl: z.string().max(2048).nullable().optional(),
	workspaceId: z.string().max(128).nullable().optional(),
	apiKey: z.string().max(512).optional(),
});

const ProviderSettingsTestResultSchema = z.object({
	ok: z.boolean(),
	message: z.string(),
	agentCount: z.number().int().nonnegative().optional(),
});

const getProviderSettingsRoute = defineRoute({
	access: { kind: "admin" },
	method: "get",
	path: "/api/admin/provider/settings",
	tags: ["admin"],
	responses: {
		200: {
			description: "当前生效的百炼接入配置（API Key 仅返回脱敏掩码，绝不返回明文）",
			content: { "application/json": { schema: z.object({ data: ProviderSettingsViewSchema }) } },
		},
		...errors,
	},
});

const putProviderSettingsRoute = defineRoute({
	access: { kind: "admin" },
	method: "put",
	path: "/api/admin/provider/settings",
	tags: ["admin"],
	request: {
		body: {
			content: { "application/json": { schema: ProviderSettingsUpdateSchema } },
		},
	},
	responses: {
		200: {
			description: "已保存并热切换百炼接入网关，不返回 API Key 明文",
			content: { "application/json": { schema: z.object({ data: ProviderSettingsViewSchema }) } },
		},
		...errors,
	},
});

const deleteProviderSettingsRoute = defineRoute({
	access: { kind: "admin" },
	method: "delete",
	path: "/api/admin/provider/settings",
	tags: ["admin"],
	responses: {
		200: {
			description: "已清除管理端覆盖并恢复环境变量配置",
			content: { "application/json": { schema: z.object({ data: ProviderSettingsViewSchema }) } },
		},
		...errors,
	},
});

const postProviderSettingsTestRoute = defineRoute({
	access: { kind: "admin" },
	method: "post",
	path: "/api/admin/provider/settings/test",
	tags: ["admin"],
	request: {
		body: {
			content: { "application/json": { schema: ProviderSettingsUpdateSchema } },
		},
	},
	responses: {
		200: {
			description: "百炼接入连通性测试结果，错误信息已脱敏",
			content: { "application/json": { schema: z.object({ data: ProviderSettingsTestResultSchema }) } },
		},
		...errors,
	},
});

@Controller()
export class AdminProviderSettingsController {
	constructor(@Inject(ProviderSettingsService) private readonly providerSettings: ProviderSettingsService) {}

	/**
	 * 读取当前生效的百炼 Base URL、Workspace ID 及脱敏后的 API Key 状态。
	 */
	@KitRoute(getProviderSettingsRoute)
	getProviderSettings(@KitInput() request: KitRequest<typeof getProviderSettingsRoute>) {
		return request.json({ data: this.providerSettings.view() }, 200);
	}

	/**
	 * 保存百炼 Base URL / Workspace ID / API Key，并即时热切换服务端 Provider 网关。
	 */
	@KitRoute(putProviderSettingsRoute)
	async putProviderSettings(@KitInput() request: KitRequest<typeof putProviderSettingsRoute>) {
		const { subject } = requireAdmin(request);
		return request.json({ data: await this.providerSettings.update(request.input, subject) }, 200);
	}

	/**
	 * 清除管理端保存的百炼覆盖配置，回退到启动环境变量配置。
	 */
	@KitRoute(deleteProviderSettingsRoute)
	async deleteProviderSettings(@KitInput() request: KitRequest<typeof deleteProviderSettingsRoute>) {
		const { subject } = requireAdmin(request);
		return request.json({ data: await this.providerSettings.reset(subject) }, 200);
	}

	/**
	 * 使用提交参数（未填 API Key 时沿用当前有效密钥）测试百炼连通性，不改动已保存配置。
	 */
	@KitRoute(postProviderSettingsTestRoute)
	async postProviderSettingsTest(@KitInput() request: KitRequest<typeof postProviderSettingsTestRoute>) {
		return request.json({ data: await this.providerSettings.test(request.input) }, 200);
	}
}
