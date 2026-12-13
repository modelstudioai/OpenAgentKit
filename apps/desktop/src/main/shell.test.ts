import { expect, test } from "vitest";
import { LoginHandoff } from "./handoff.ts";
import {
	decidePreviewNavigation,
	decideWindowOpen,
	loginPolicy,
	mainNavigation,
	parseEnterprise,
} from "./navigation.ts";
import { devWebUrl, sitePartition } from "./paths.ts";

const origin = "https://kit.example.test";
const provider = { issuer: "https://id.example.test/realms/kit", clientId: "kit-web" };
const endpoint = `${provider.issuer}/protocol/openid-connect/auth?client_id=kit-web`;
const direct = `${endpoint}&response_type=code&code_challenge=example&code_challenge_method=S256&state=nonce&redirect_uri=${encodeURIComponent(`${origin}/`)}`;
const par = `${endpoint}&request_uri=urn:ietf:params:oauth:request_uri:unique`;

test("桌面按站点隔离持久分区，开发端口经校验", () => {
	expect(sitePartition(origin)).toBe(sitePartition(`${origin}/chat`));
	expect(sitePartition(origin)).not.toBe(sitePartition(`${origin}:8080`));
	expect(devWebUrl()).toBe("http://localhost:5173/");
	expect(devWebUrl("5179")).toBe("http://localhost:5179/");
	expect(() => devWebUrl("0")).toThrow("端口");
});
test.each([direct, par])("普通授权和 PAR 都只允许独立内置登录窗 %s", (url) => {
	const allow = loginPolicy(origin, parseEnterprise(provider, false), false);
	expect(mainNavigation(url, origin, false)).toBe("deny");
	expect(decideWindowOpen(url)).toBe("deny");
	expect(allow("https://upstream.example.test/login")).toBe(false);
	expect(allow(url)).toBe(true);
	expect(allow("https://upstream.example.test/mfa")).toBe(true);
	expect(allow("http://insecure.example.test/")).toBe(false);
	expect(allow(`${origin}/chat`)).toBe(false);
	expect(allow(`${origin}/?code=code&state=nonce`)).toBe(true);
	expect(allow("https://upstream.example.test/mfa")).toBe(false);
});
test("拒绝未经配置的身份源、混合 PAR、伪造跳转和不匹配的回调", () => {
	const allow = loginPolicy(origin, provider, false);
	for (const target of [
		direct.replace("kit-web", "other"),
		direct.replace("kit.example", "other.example"),
		direct.replace("id.example", "other.example"),
		`${direct}&client_id=kit-web`,
		`${par}&redirect_uri=x`,
		endpoint,
		"javascript:alert(1)",
		"file:///tmp/a",
		"https://user@kit.example.test/",
	])
		expect(allow(target), target).toBe(false);
	expect(allow(direct)).toBe(true);
	expect(allow(`${origin}/?state=wrong&code=code`)).toBe(false);
	expect(allow(`${origin}/#state=nonce&error=denied`)).toBe(true);
	expect(() => parseEnterprise({ ...provider, issuer: "http://id.example.test/realms/kit" }, false)).toThrow();
});
test("业务窗口可打开普通网页，预览窗只接受本站 blob 和占位文档", () => {
	expect(mainNavigation(`${origin}/chat`, origin, false)).toBe("allow");
	expect(mainNavigation("https://outside.example", origin, true)).toBe("deny");
	expect(decideWindowOpen("about:blank")).toBe("preview");
	expect(decideWindowOpen("https://example.test/guide")).toBe("external");
	for (const url of ["openagentkit://callback", "file:///tmp/secret.pdf", "https://user:secret@example.test/"])
		expect(decideWindowOpen(url)).toBe("deny");
	expect(decidePreviewNavigation(`blob:${origin}/123`, origin)).toBe("allow");
	expect(decidePreviewNavigation("blob:https://other.example/123", origin)).toBe("deny");
});
test("两窗仅交接公开标识，取消、重放和身份不一致均不能确认", async () => {
	const identity = { memberId: "member", sessionId: "session" };
	const login = new LoginHandoff("tx");
	login.offer({ ...identity, extra: "must not forward" });
	expect(await login.result).toEqual({ transaction: "tx", ...identity });
	expect(login.confirm("stale", identity)).toBe(false);
	expect(login.confirm("tx", identity)).toBe(true);
	expect(login.confirm("tx", identity)).toBe(false);
	const mismatch = new LoginHandoff("tx");
	mismatch.offer(identity);
	expect(mismatch.confirm("tx", { ...identity, sessionId: "other" })).toBe(false);
	const cancel = new LoginHandoff("tx");
	cancel.cancel();
	expect(await cancel.result).toBeNull();
	expect(() => cancel.offer(identity)).toThrow();
	const pending = new LoginHandoff("pending");
	pending.offer(identity);
	const receipt = await pending.result;
	pending.cancel();
	expect(pending.confirm(receipt?.transaction, identity)).toBe(false);
	expect(() => new LoginHandoff("tx").offer({})).toThrow();
});

test("首次登录移交只投影显示字段且禁止过期、重放或混入主动关联", async () => {
	const pending = {
		state: "flow",
		expires_at: new Date(Date.now() + 60000).toISOString(),
		profile: { subject: "user", preferred_username: "alice" },
	};
	const handoff = new LoginHandoff("first");
	expect(() => handoff.transfer({ ...pending, expires_at: "invalid" })).toThrow();
	expect(() => handoff.transfer({ ...pending, expires_at: new Date(0).toISOString() })).toThrow();
	expect(() => handoff.transfer({ ...pending, profile: {} })).toThrow();
	handoff.transfer({ ...pending, profile: { ...pending.profile, token: "ignored" }, password: "ignored" });
	handoff.cancel();
	expect(await handoff.result).toEqual({ transaction: "first", onboarding: pending });
	expect(() => handoff.transfer(pending)).toThrow();
	expect(() => handoff.offer({ memberId: "member", sessionId: "session" })).toThrow();
	expect(() => new LoginHandoff("link", "session").transfer(pending)).toThrow();
});
