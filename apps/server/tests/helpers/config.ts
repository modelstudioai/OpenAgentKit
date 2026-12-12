import { loadConfig } from "../../src/config.ts";

/** 测试使用隔离的 Realm 元数据，签名与成员绑定由认证用例单独覆盖。 */
export function testConfig(env: NodeJS.ProcessEnv) {
	const { FIXTURE_MACHINE, FIXTURE_MACHINES, ...settings } = env;
	const config = loadConfig({
		KIT_OIDC_ISSUER: "https://sso.example.test/realms/kit",
		KIT_OIDC_CLIENT_ID: "kit-web",
		KIT_OIDC_AUDIENCE: "kit-api",
		KIT_AGENT_ACCESS_MODE: "prepare",
		...settings,
	});
	// 单测使用易辨识的内存机器样本，正式配置解析另测密钥长度和轮换约束。
	const seen = new Set(config.adminPrincipals.map(({ token }) => token));
	for (const sample of [FIXTURE_MACHINE, ...(FIXTURE_MACHINES ?? "").split(",")]) {
		const [token, role = "admin"] = sample?.split(":") ?? [];
		if (!token || seen.has(token)) continue;
		seen.add(token);
		if (role === "admin") config.adminPrincipals.push({ token, role, machineId: `fixture-${seen.size}` });
	}
	return config;
}
