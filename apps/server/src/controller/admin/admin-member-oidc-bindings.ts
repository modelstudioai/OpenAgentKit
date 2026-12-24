import { Controller, Inject } from "@nestjs/common";
import { KitError, MemberOidcBindingInputSchema, MemberOidcBindingResponseSchema } from "@openagentkit/sdk/protocol";
import { requireAdmin } from "../../http/identity.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { OidcAuthService } from "../../service/shared/oidc-auth.ts";

const path = "/api/admin/members/{memberId}/oidc-binding";
const params = z.object({ memberId: z.string().min(1) });
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }) });
const errorContent = { "application/json": { schema: errorSchema } };
const errors = {
	400: { description: "绑定参数无效", content: errorContent },
	401: { description: "缺少管理员身份", content: errorContent },
	403: { description: "当前管理身份无权执行此操作", content: errorContent },
	404: { description: "成员不存在或部署未配置 Keycloak", content: errorContent },
	409: { description: "成员或 Keycloak 用户已存在其他绑定", content: errorContent },
};
const bindingResponse = {
	description: "当前 Keycloak 绑定",
	content: { "application/json": { schema: MemberOidcBindingResponseSchema } },
};

const getBinding = defineRoute({
	access: { kind: "admin" },
	method: "get",
	path,
	tags: ["admin"],
	request: { params, headers: z.object({ "x-kit-auth-source": z.string().optional() }) },
	responses: { 200: bindingResponse, ...errors },
});
const putBinding = defineRoute({
	access: { kind: "admin" },
	method: "put",
	path,
	tags: ["admin"],
	request: {
		headers: z.object({ "x-kit-auth-source": z.string().optional() }),
		params,
		body: { required: true, content: { "application/json": { schema: MemberOidcBindingInputSchema } } },
	},
	responses: { 200: bindingResponse, ...errors },
});
const deleteBinding = defineRoute({
	access: { kind: "admin" },
	method: "delete",
	path,
	tags: ["admin"],
	request: { params, headers: z.object({ "x-kit-auth-source": z.string().optional() }) },
	responses: { 204: { description: "已解除当前成员的 Keycloak 绑定" }, ...errors },
});

@Controller()
export class AdminMemberOidcBindingsController {
	constructor(@Inject(OidcAuthService) private readonly oidcAuth: OidcAuthService) {}

	/**
	 * 查询员工当前关联的 Keycloak 账号。
	 * @param request - 路径参数 memberId 指定本地员工。
	 * @return 200，data 包含当前绑定，尚未绑定时为 null。
	 */
	@KitRoute(getBinding)
	async get(@KitInput() request: KitRequest<typeof getBinding>) {
		return this.oidcAuth.withSource("member", request.header("x-kit-auth-source"), async () => {
			return request.json({ data: await this.oidcAuth.getBinding(request.params.memberId) }, 200);
		});
	}

	/**
	 * 将 Keycloak 账号绑定到指定员工。
	 * @param request - 路径参数 memberId 指定员工，请求体 sub 标识企业账号。
	 * @return 200，data 包含生效的绑定。
	 */
	@KitRoute(putBinding, () => {
		throw new KitError("invalid_request", "请填写有效的 Keycloak subject");
	})
	async bind(@KitInput() request: KitRequest<typeof putBinding>) {
		return this.oidcAuth.withSource("member", request.header("x-kit-auth-source"), async () => {
			const admin = requireAdmin(request);
			const binding = await this.oidcAuth.bind(request.params.memberId, request.input.sub, admin.subject);
			return request.json({ data: binding }, 200);
		});
	}

	/**
	 * 解除员工的 Keycloak 绑定并撤销对应访问。
	 * @param request - 路径参数 memberId 指定本地员工。
	 * @return 204，响应体为空。
	 */
	@KitRoute(deleteBinding)
	async unbind(@KitInput() request: KitRequest<typeof deleteBinding>) {
		return this.oidcAuth.withSource("member", request.header("x-kit-auth-source"), async () => {
			const admin = requireAdmin(request);
			if (request.adminSession && !(Date.now() - Date.parse(request.adminSession.authenticatedAt) < 5 * 60_000))
				throw new KitError("forbidden", "解除企业绑定前请重新登录管理端");
			await this.oidcAuth.unbind(request.params.memberId, admin.subject);
			return request.empty(204);
		});
	}
}
