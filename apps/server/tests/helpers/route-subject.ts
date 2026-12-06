import { randomBytes } from "node:crypto";
import { vi } from "vitest";
import * as identity from "../../src/http/identity.ts";
import { signJwt, verifyJwtClaims } from "../../src/utils/jwt.ts";
import { testConfig } from "./config.ts";

const jwtSecret = randomBytes(32).toString("base64url");
const routeFixtures = new WeakSet<ReturnType<typeof testConfig>>();
const { resolveIdentity } = identity;

/** 业务路由夹具使用签名测试主体。登录和凭据校验用例走真实解析器。 */
export function routeTestConfig(env: NodeJS.ProcessEnv) {
	const config = testConfig(env);
	routeFixtures.add(config);
	vi.spyOn(identity, "resolveIdentity").mockImplementation(async (request, requestConfig, memberAuth, access) => {
		const auth = request.header("authorization");
		if (routeFixtures.has(requestConfig) && auth?.startsWith("Bearer ")) {
			const subject = verifyJwtClaims(auth.slice(7), jwtSecret);
			if (subject) {
				request.authExpiresAt = subject.expiresAt;
				return subject.identity;
			}
		}
		return resolveIdentity(request, requestConfig, memberAuth, access);
	});
	return config;
}

export function employeeHeaders(subjectId: string) {
	return { authorization: `Bearer ${signJwt({ sub: subjectId }, jwtSecret)}` };
}
