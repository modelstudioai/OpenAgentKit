import { OpenAPIRegistry, OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import type { Type } from "@nestjs/common";
import type { OpenAPIObject } from "@nestjs/swagger";
import { PROTOCOL_VERSION } from "@openagentkit/sdk/protocol";
import { controllerContracts } from "./routes.ts";
import { z } from "./schemas.ts";

export function generateOpenApi(controllers: readonly Type[]): OpenAPIObject {
	const registry = new OpenAPIRegistry();
	const contracts = controllerContracts(controllers);
	if (contracts.some(({ access }) => access.kind === "worker" && access.credential === "device")) {
		registry.registerComponent("securitySchemes", "DeviceBearer", {
			type: "http",
			scheme: "bearer",
			description: "仅用于独立 Worker。由一次性配对签发，不接受员工 Cookie 或管理凭据。",
		});
	}
	const authUnavailable = registry.registerComponent("responses", "KeycloakAdminAuthorizationUnavailable", {
		description: "暂时无法复核 Keycloak 管理员权限",
		content: {
			"application/json": {
				schema: {
					$ref: "#/components/schemas/KeycloakAdminAuthorizationUnavailable",
				},
			},
		},
	}).ref;
	registry.register(
		"KeycloakAdminAuthorizationUnavailable",
		z.object({
			error: z.object({
				code: z.literal("provider_error"),
				message: z.string(),
				retryable: z.literal(true),
				details: z.object({ reason: z.literal("oidc_admin_authorization_unavailable") }),
			}),
		}),
	);
	for (const { access, hide: _hide, ...route } of contracts) {
		if (access.kind === "worker" && access.credential === "device") route.security = [{ DeviceBearer: [] }];
		if (access.kind === "admin" && access.session !== "logout" && !route.responses[502]) {
			route.responses = { ...route.responses, 502: authUnavailable };
		}
		registry.registerPath(route);
	}

	// 保持原有 Zod 文档转换方式和 SDK 类型语义。
	return new OpenApiGeneratorV3(registry.definitions).generateDocument({
		openapi: "3.1.0",
		info: { title: "OpenAgentKit Server", version: PROTOCOL_VERSION },
		tags: [
			{ name: "meta", description: "探针与运行时公开配置（不需要身份）" },
			{ name: "kit", description: "数据面：终端用户的目录、会话、消息、流与文件" },
			{ name: "admin", description: "控制面管理，使用管理员 Cookie 会话或管理 Bearer" },
			{ name: "admin-debug", description: "控制面：已发布 Agent 的管理员调试会话与文件" },
		],
	}) as OpenAPIObject;
}
