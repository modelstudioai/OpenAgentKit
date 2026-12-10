import { loadConfig } from "../../src/config.ts";

/** 测试使用隔离的 Realm 元数据，签名与成员绑定由认证用例单独覆盖。 */
export function testConfig(env: NodeJS.ProcessEnv) {
	return loadConfig({
		KIT_OIDC_ISSUER: "https://sso.example.test/realms/kit",
		KIT_OIDC_CLIENT_ID: "kit-web",
		KIT_OIDC_AUDIENCE: "kit-api",
		/** 单测默认不连本机 MongoDB；需要正文存储时注入内存假实现或显式传入连接串。 */
		KIT_MONGODB_URL: "off",
		...env,
	});
}
