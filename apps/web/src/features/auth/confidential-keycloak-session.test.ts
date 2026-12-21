import { createCookieMemberAuthController } from "@openagentkit/sdk/auth";
import { afterEach, expect, it, vi } from "vitest";
import {
	captureConfidentialCallback,
	clearConfidentialRedirect,
	createConfidentialKeycloakSession,
} from "./confidential-keycloak-session.ts";

const issuer = "https://login.example/auth/realms/employees";
const config = { issuer, clientId: "web" };
const api = "https://api.example/prefix";
const page = "https://web.example/chat/demo/session-1";
const callbackPage = "https://web.example/";
function browser() {
	const data = new Map<string, string>();
	const location = Object.assign(new URL(page), { assign: vi.fn() });
	const history = {
		replaceState: (_: unknown, __: string, value: URL) => {
			location.href = value.href;
		},
	};
	vi.stubGlobal("window", {
		location,
		history,
		sessionStorage: {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => data.set(k, v),
			removeItem: (k: string) => data.delete(k),
		},
	});
	return { location, data };
}
function authorize() {
	const url = new URL(`${issuer}/protocol/openid-connect/auth`);
	url.search = new URLSearchParams({ state: "test-state", client_id: "web", redirect_uri: callbackPage }).toString();
	return url;
}
afterEach(() => vi.unstubAllGlobals());

it("回调在读取配置前恢复原始 API 和深链，不持久化授权码，仅交给初始部署", () => {
	const { location, data } = browser();
	location.search = `?api=${encodeURIComponent(api)}&lang=zh-CN`;
	location.hash = "#message";
	const original = location.href;
	const start = createConfidentialKeycloakSession(config, api, undefined);
	expect(start.redirectUri).toBe(callbackPage);
	start.redirect(authorize().href, "prior-id");
	location.href = `${callbackPage}#state=test-state&code=one-time-code&iss=${encodeURIComponent(issuer)}`;
	const captured = captureConfidentialCallback();
	expect(location.href).toBe(original);
	expect([...data.values()].join("")).not.toContain("one-time-code");
	expect(() => createConfidentialKeycloakSession(config, "https://other.example", captured).restore()).toThrow(
		"不匹配",
	);
	expect(createConfidentialKeycloakSession(config, api, captured).restore()).toEqual({
		kind: "code",
		state: "test-state",
		code: "one-time-code",
		previousSessionId: "prior-id",
	});
});

it("旧标签或伪造 state 不能提交授权码，公开客户端的回调留给 keycloak-js", () => {
	const { location } = browser();
	createConfidentialKeycloakSession(config, api, undefined).redirect(authorize().href);
	clearConfidentialRedirect();
	location.href = `${callbackPage}#state=public&code=public-code`;
	expect(captureConfidentialCallback()).toBeUndefined();
	expect(location.hash).toContain("public-code");
	location.href = `${page}?api=${encodeURIComponent(api)}`;
	createConfidentialKeycloakSession(config, api, undefined).redirect(authorize().href);
	location.href = `${callbackPage}#state=other&code=invalid`;
	const captured = captureConfidentialCallback();
	expect(location.searchParams.get("api")).toBe(api);
	expect(() => createConfidentialKeycloakSession(config, api, captured).restore()).toThrow("不匹配");
	expect(location.hash).toBe("");
});

it.each([
	{ fragment: "#code=unverified&session_state=session", started: true },
	{ fragment: "#error=access_denied", started: false },
])("机密回调缺少 state 时清理片段并拒绝恢复旧会话 ($fragment)", async ({ fragment, started }) => {
	const { location } = browser();
	if (started) {
		location.search = `?api=${encodeURIComponent(api)}`;
		createConfidentialKeycloakSession(config, api, undefined).redirect(authorize().href, "prior-id");
	}
	location.href = callbackPage + fragment;
	const captured = captureConfidentialCallback();
	const fetchImpl = vi.fn(async () =>
		Response.json({ data: { session_id: "prior-id", member: { member_id: "old-account" } } }),
	);
	const controller = createCookieMemberAuthController({
		baseUrl: api,
		mode: "oidc",
		passwordLogin: true,
		confidentialOidc: createConfidentialKeycloakSession(config, api, captured),
		fetchImpl,
	});
	try {
		await controller.start();
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", error: expect.stringContaining("不匹配") });
		await controller.retry();
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(location.hash).toBe("");
		expect(location.searchParams.get("api")).toBe(started ? api : null);
	} finally {
		controller.dispose();
	}
});

it("授权地址必须来自当前 Realm 并指回网页根路径", () => {
	const { location, data } = browser();
	const session = createConfidentialKeycloakSession(config, api, undefined);
	const url = authorize();
	url.hostname = "other.example";
	expect(() => session.redirect(url.href)).toThrow("授权地址");
	const wrongCallback = authorize();
	wrongCallback.searchParams.set("redirect_uri", page);
	expect(() => session.redirect(wrongCallback.href)).toThrow("授权地址");
	expect(location.assign).not.toHaveBeenCalled();
	expect(data.size).toBe(0);
});

it("PAR 跳转使用独立 state，并沿用原网页回调校验", () => {
	const { location } = browser();
	const url = new URL(`${issuer}/protocol/openid-connect/auth`);
	url.search = new URLSearchParams({
		client_id: config.clientId,
		request_uri: "urn:ietf:params:oauth:request_uri:test-reference",
	}).toString();
	const session = createConfidentialKeycloakSession(config, api, undefined);
	expect(() => session.redirect(url.href)).toThrow("授权地址");
	expect(() => session.redirect(`${url.href}&redirect_uri=https://elsewhere.example`, undefined, "test-state")).toThrow(
		"授权地址",
	);
	expect(location.assign).not.toHaveBeenCalled();
	session.redirect(url.href, "prior-id", "test-state");
	expect(location.assign).toHaveBeenCalledWith(url.href);
	location.href = `${callbackPage}#state=test-state&code=par-code&iss=${encodeURIComponent(issuer)}`;
	const returned = createConfidentialKeycloakSession(config, api, captureConfidentialCallback());
	expect(returned.restore()).toEqual({
		kind: "code",
		state: "test-state",
		code: "par-code",
		previousSessionId: "prior-id",
	});
	expect(location.href).toBe(page);
});

it.each(["wrong", "?api=other"])("恢复深链之前拒绝错误落点 %s", (suffix) => {
	const { location } = browser();
	createConfidentialKeycloakSession(config, api, undefined).redirect(authorize().href);
	location.href = `${callbackPage}${suffix}#state=test-state&code=invalid`;
	expect(() => captureConfidentialCallback()).toThrow();
	expect(location.hash).toBe("");
});
