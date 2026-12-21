import { createCookieMemberAuthController } from "@openagentkit/sdk/auth";
import { afterEach, expect, it, vi } from "vitest";
import { watchDesktopSession } from "./desktop-foreground.ts";
import { accountLinks, rememberProvider, requestDesktopLogin } from "./desktop-session.ts";

const provider = { issuer: "https://login.example", clientId: "desktop" };
const receipt = { transaction: "transaction", sessionId: "session", memberId: "alice" };

async function session() {
	const now = new Date().toISOString();
	return Response.json({
		data: {
			session_id: receipt.sessionId,
			expires_at: new Date(Date.now() + 60_000).toISOString(),
			identity: { subjectId: receipt.memberId },
			member: {
				member_id: receipt.memberId,
				username: "alice",
				display_name: "Alice",
				status: "active",
				created_at: now,
				updated_at: now,
			},
		},
	});
}

async function expired() {
	return Response.json({ error: { message: "expired", code: "unauthorized" } }, { status: 401 });
}

afterEach(() => vi.unstubAllGlobals());

it("主窗取消、回执账号不符或确认超时均不发布身份，重新点击后才能交接", async () => {
	const fetchImpl = vi.fn(session).mockImplementationOnce(expired);
	const controller = createCookieMemberAuthController({
		baseUrl: "https://kit.example",
		mode: "oidc",
		passwordLogin: true,
		fetchImpl,
	});
	const host = {
		role: "main" as const,
		version: 2,
		ready: async () => 2,
		openLogin: vi.fn<() => Promise<typeof receipt | null>>().mockResolvedValue(receipt),
		confirm: vi.fn().mockResolvedValue(false),
	};
	try {
		rememberProvider(controller, provider);
		await controller.start();
		expect(host.openLogin).not.toHaveBeenCalled();
		host.openLogin.mockResolvedValueOnce(null);
		expect(await requestDesktopLogin(host, controller)).toBe(false);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		host.openLogin.mockResolvedValueOnce({ ...receipt, memberId: "bob" });
		await expect(requestDesktopLogin(host, controller)).rejects.toThrow();
		expect(host.confirm.mock.calls).toEqual([[receipt.transaction, null]]);
		await expect(requestDesktopLogin(host, controller)).rejects.toThrow();
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", pending: false, client: null });
		host.confirm.mockResolvedValue(true);
		expect(await requestDesktopLogin(host, controller)).toBe(true);
		expect(host.openLogin).toHaveBeenLastCalledWith(provider);
		expect(host.confirm).toHaveBeenLastCalledWith(receipt.transaction, { memberId: "alice", sessionId: "session" });
		expect(controller.getSnapshot().member?.member_id).toBe("alice");
	} finally {
		controller.dispose();
	}
});

it.each(["focus", "visibilitychange"])("主窗 %s 复核 Cookie，过期后焦点事件不能恢复未经确认的新会话", async (name) => {
	const page = Object.assign(new EventTarget(), { visibilityState: "hidden" });
	vi.stubGlobal("document", page);
	vi.stubGlobal("window", new EventTarget());
	const fetchImpl = vi.fn(session).mockImplementationOnce(session).mockImplementationOnce(expired);
	const controller = createCookieMemberAuthController({
		baseUrl: "https://kit.example",
		mode: "member",
		passwordLogin: true,
		fetchImpl,
	});
	try {
		await controller.start();
		const stop = watchDesktopSession(controller);
		window.dispatchEvent(new Event("focus"));
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		page.visibilityState = "visible";
		const target = name === "focus" ? window : page;
		target.dispatchEvent(new Event(name));
		await vi.waitFor(() => expect(controller.getSnapshot().status).toBe("signed-out"));
		window.dispatchEvent(new Event("focus"));
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		stop();
	} finally {
		controller.dispose();
	}
});

it.each([
	{ bound: ["keycloak"], method: "password", remaining: ["example"] },
	{ bound: ["example"], method: "password", remaining: ["keycloak"] },
	{ bound: ["keycloak", "example"], method: "password", remaining: [] },
	{ bound: ["example"], method: "oidc", remaining: [] },
])("仅允许密码会话关联剩余来源 $method $bound", async ({ bound, method, remaining }) => {
	const items = ["keycloak", "example"].map((id) => ({ ...provider, id, label: id }));
	const controller = createCookieMemberAuthController({
		mode: "oidc",
		passwordLogin: true,
		baseUrl: "https://kit.example",
		sources: { items, current: "keycloak", create: () => ({}) },
		fetchImpl: async () => {
			const { data } = await (await session()).json();
			return Response.json({
				data: {
					...data,
					login_method: method,
					member: {
						...data.member,
						has_password: true,
						oidc_bound: true,
						oidc_sources: items.filter((i) => bound.includes(i.id)),
					},
				},
			});
		},
	});
	try {
		await controller.start();
		expect(controller.getSnapshot().status).toBe("signed-in");
		const { enabled, sources } = accountLinks(controller);
		expect(enabled ? sources?.map((s) => s.id) : []).toEqual(remaining);
	} finally {
		controller.dispose();
	}
});
