import { describe, expect, it } from "vitest";
import { MemberViewSchema } from "./api.ts";
import { KitServerAuthConfigSchema, readLoginCapabilities } from "./config.ts";

const oidc = { issuer: "https://id.example.org/realms/users", clientId: "kit" };
const auth = { mode: "oidc" as const, passwordLogin: false, oidc };
const adminAuth = { mode: "oidc" as const, redirectUri: "https://admin.example.org/" };
const member = { passwordLogin: false, oidcLogin: true };
const admin = { passwordLogin: true, oidcLogin: false };
describe("分端登录能力兼容", () => {
	it("旧员工配置不能自行打开管理端，保留已有管理回调", () => {
		expect(readLoginCapabilities({ auth }).admin).toEqual({ passwordLogin: false, oidcLogin: false });
		expect(readLoginCapabilities({ auth, adminAuth }).admin).toEqual({ passwordLogin: false, oidcLogin: true });
	});
	it("独立读取密码开关，不接受矛盾的双写结果和无回调的企业管理入口", () => {
		expect(KitServerAuthConfigSchema.parse(auth).passwordLogin).toBe(false);
		expect(readLoginCapabilities({ auth, login: { member, admin } })).toEqual({ member, admin });
		expect(() =>
			readLoginCapabilities({ auth, login: { member: { ...member, passwordLogin: true }, admin } }),
		).toThrow();
		expect(() => readLoginCapabilities({ auth, login: { member, admin: { ...admin, oidcLogin: true } } })).toThrow();
	});
	it("双凭据标志不透传历史登录字段", () => {
		const account = {
			member_id: "m",
			username: "person",
			display_name: "用户",
			created_at: "",
			updated_at: "",
			status: "active",
		};
		expect(MemberViewSchema.parse({ ...account, auth_type: "local" })).not.toHaveProperty("auth_type");
		expect(MemberViewSchema.parse({ ...account, has_password: true, oidc_bound: true })).toMatchObject({
			has_password: true,
			oidc_bound: true,
		});
	});
});
