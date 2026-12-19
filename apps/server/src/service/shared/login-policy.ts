import { KitError } from "@openagentkit/sdk/protocol";
import type { OidcConfig, ServerConfig } from "../../config.ts";
import type { KitAccountType } from "../../entity/tables/kit-members.entity.ts";
import type { VerifiedToken } from "./keycloak-provider.ts";
export class LoginPolicy {
	static readonly member = new LoginPolicy("member");
	static readonly admin = new LoginPolicy("admin");
	private constructor(private readonly type: KitAccountType) {}

	requirePassword(config: ServerConfig) {
		if (this.type === "member" && !config.passwordLogin) throw new KitError("forbidden", "当前部署已关闭员工密码登录");
		if (this.type === "admin" && !config.adminPasswordLogin)
			throw new KitError("forbidden", "当前部署已关闭管理端密码登录");
	}
	requireGroup(config: OidcConfig, proof: VerifiedToken) {
		if (this.type === "admin") {
			const group = config.groups?.admin;
			if (group && !proof.groups?.includes(group)) throw LoginPolicy.groupRequired();
			return;
		}
		const group = config.groups?.user;
		if (group && !(config.legacyDualGroup && proof.ungrouped) && !proof.groups?.includes(group))
			throw new KitError("forbidden", "企业账号没有员工端访问权限", {
				details: { reason: "oidc_user_group_required" },
			});
	}
	static readonly groupRequired = () =>
		new KitError("forbidden", "企业账号没有管理端访问权限", {
			details: { reason: "oidc_admin_group_required" },
		});
}
