import { PROTOCOL_VERSION } from "@openagentkit/sdk/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootstrapClient } from "./kit.ts";

const oidc = { issuer: "https://sso.example.test/realms/kit", clientId: "kit-web" };
const auth = { mode: "oidc", passwordLogin: true, oidc };

function location(options: { injected?: string; query?: string } = {}) {
	const values = new Map<string, string>();
	vi.stubGlobal("window", {
		location: {
			origin: "https://web.example.test",
			hash: "",
			search: options.query ? `?agent=demo&api=${encodeURIComponent(options.query)}` : "?agent=demo",
		},
		__OPENAGENTPACK_KIT__: options.injected ? { apiBaseUrl: options.injected } : undefined,
		sessionStorage: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value),
			removeItem: (key: string) => values.delete(key),
		},
	});
}

describe("体验页配置与成员认证接线", () => {
	afterEach(() => vi.unstubAllGlobals());

	// 保护宿主/查询参数/公开配置的地址优先级，并禁止认证恢复前发出匿名业务请求。
	it.each([
		{
			injected: "https://HOST.example.test:443/prefix/",
			query: "https://query.example.test",
			probe: "https://host.example.test/prefix",
			target: "https://host.example.test/prefix",
		},
		{
			query: "https://QUERY.example.test:443/prefix/",
			probe: "https://query.example.test/prefix",
			target: "https://query.example.test/prefix",
		},
		{ probe: "https://web.example.test", target: "https://api.example.test/prefix" },
	])("按完整目标地址初始化两种登录方式：$target", async ({ injected, query, probe, target }) => {
		location({ injected, query });
		const data = { apiBaseUrl: "https://api.example.test/prefix/", protocolVersion: PROTOCOL_VERSION, auth };
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data }));
		const { controller, baseUrl } = await bootstrapClient(fetchImpl);
		try {
			expect(baseUrl).toBe(target);
			expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${probe}/api/config`);
			expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).has("authorization")).toBe(false);
			expect(controller.getSnapshot().client).toBeNull();
			expect(controller.mode).toBe("oidc");
			expect(controller.passwordLogin).toBe(true);
			expect(fetchImpl).toHaveBeenCalledTimes(1);
			expect(new URLSearchParams(window.location.search).get("agent")).toBe("demo");
		} finally {
			controller.dispose();
		}
	});

	it.each([
		undefined,
		{ mode: "anonymous", passwordLogin: true },
		{ mode: "member", passwordLogin: true },
		{ mode: "oidc", passwordLogin: false, oidc },
	])("服务端缺少任一登录方式时终止初始化，不发送业务请求：%j", async (incompatibleAuth) => {
		location();
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
			Response.json({
				data: { apiBaseUrl: "", protocolVersion: PROTOCOL_VERSION, auth: incompatibleAuth },
			}),
		);
		await expect(bootstrapClient(fetchImpl)).rejects.toThrow("体验页需要同时支持密码登录和企业登录");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it("公开配置协议不兼容时终止初始化，不进行登录恢复或业务请求", async () => {
		location();
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(Response.json({ data: { apiBaseUrl: "", protocolVersion: "1.0.0" } }));
		await expect(bootstrapClient(fetchImpl)).rejects.toThrow("协议版本不兼容");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});
});
