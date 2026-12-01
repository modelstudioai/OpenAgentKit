import { vi } from "vitest";
import * as identity from "../../src/services/identity.ts";
import { testConfig } from "./config.ts";

const routeFixtures = new WeakSet<ReturnType<typeof testConfig>>();
const resolveIdentity = identity.resolveIdentity;
export const employeeRequest = { headers: { cookie: "kit_subject=employee" } };

/** 业务路由测试通过 cookie 指定模拟主体；所有凭据校验用例直接使用真实身份解析器。 */
export function routeTestConfig(env: NodeJS.ProcessEnv) {
	const config = testConfig(env);
	routeFixtures.add(config);
	vi.spyOn(identity, "resolveIdentity").mockImplementation(async (c) => {
		const subjectId = c.req.header("cookie")?.match(/(?:^|;\s*)kit_subject=([^;]+)/)?.[1];
		if (subjectId && routeFixtures.has(c.get("services").config) && !c.req.header("authorization")) {
			return { subjectId };
		}
		return resolveIdentity(c);
	});
	return config;
}
