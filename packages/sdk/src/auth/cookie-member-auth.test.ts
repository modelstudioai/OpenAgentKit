import { afterEach, describe, expect, it, vi } from "vitest";
import type { CookieMemberAuthView } from "../protocol/index.ts";
import { createKitClient } from "../providers/kit/client.ts";
import { type CookieMemberAuthOptions, createCookieMemberAuthController } from "./cookie-member-auth.ts";
import { createMemberAuthController, type MemberAuthController } from "./member-auth.ts";

function view(name: string): CookieMemberAuthView {
	const time = new Date().toISOString();
	return {
		session_id: `session_${name}`,
		expires_at: new Date(Date.now() + 300_000).toISOString(),
		identity: { subjectId: name },
		member: {
			member_id: name,
			username: name,
			display_name: name,
			auth_type: "local",
			status: "active",
			created_at: time,
			updated_at: time,
		},
	};
}
function rejected(status: number, details?: { reason: string }) {
	return Response.json(
		{ error: { message: "denied", code: status === 403 ? "forbidden" : "unauthorized", details } },
		{ status },
	);
}
const json = (data: unknown) => Response.json({ data });
const controllers: MemberAuthController[] = [];
afterEach(() => {
	for (const controller of controllers.splice(0)) controller.dispose();
});
function fixture(fetchImpl: typeof fetch, options: Partial<CookieMemberAuthOptions> = {}) {
	let events: Parameters<NonNullable<CookieMemberAuthOptions["events"]>["subscribe"]>[0] | undefined;
	const controller = createCookieMemberAuthController({
		baseUrl: "https://kit.example/team",
		mode: "member",
		passwordLogin: true,
		fetchImpl,
		events: {
			subscribe: (value) => {
				events = value;
				return () => {
					events = undefined;
				};
			},
			announce: vi.fn(),
		},
		...options,
	});
	controllers.push(controller);
	return { controller, events: () => events! };
}

describe("浏览器 Kit Cookie 会话", () => {
	it("中断的交接不能通过启动或重新同步接管 Cookie，显式交接成功后恢复同步", async () => {
		const issued = view("alice");
		const fetchImpl = vi.fn(async () => json(issued));
		const { controller, events } = fixture(fetchImpl, { restoreExistingCookie: false });
		await controller.start();
		events().synchronize();
		await controller.retry();
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", client: null });
		await controller.restoreCookieSession(issued.session_id, async () => true);
		await controller.retry();
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		expect(controller.getSnapshot().member?.member_id).toBe("alice");
	});
	it("主窗复核超时释放登录操作，丢弃迟到的响应并允许新交接", async () => {
		const timeout = new AbortController();
		const issued = view("alice");
		let resolveLate!: (response: Response) => void;
		const late = new Promise<Response>((resolve) => {
			resolveLate = resolve;
		});
		const { controller } = fixture(vi.fn(async () => json(issued)).mockReturnValueOnce(late));
		const confirm = vi.fn(async () => true);
		const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
		try {
			const attempt = controller.restoreCookieSession(issued.session_id, confirm);
			timeout.abort();
			await expect(attempt).rejects.toThrow();
			expect(controller.getSnapshot()).toMatchObject({ pending: false, client: null });
			resolveLate(json(issued));
			await controller.restoreCookieSession(issued.session_id, confirm);
			expect(confirm).toHaveBeenCalledTimes(1);
		} finally {
			timer.mockRestore();
		}
	});
	it("交接绑定公开会话 ID，只有主窗确认后才发布工作区客户端", async () => {
		const issued = view("alice");
		const { controller } = fixture(async (_url, init) => {
			const id = new Headers(init?.headers).get("x-kit-session-id");
			return id ? json(issued) : rejected(401);
		});
		await controller.start();
		const confirm = vi.fn(async () => false);
		await expect(controller.restoreCookieSession("stale", confirm)).rejects.toThrow();
		expect(confirm).not.toHaveBeenCalled();
		await expect(controller.restoreCookieSession(issued.session_id, confirm)).rejects.toThrow();
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", client: null });
		await controller.restoreCookieSession(issued.session_id, async (actual) => {
			expect(actual.member.member_id).toBe("alice");
			expect(controller.getSnapshot().client).toBeNull();
			return true;
		});
		expect(controller.getSnapshot().status).toBe("signed-in");
	});
	it.each([404, 405, 501])("纯访客后端缺少成员端点（%i），后续聚焦沿用访客客户端", async (status) => {
		const fetchImpl = vi.fn(async () => new Response(null, { status }));
		const { controller, events } = fixture(fetchImpl, { mode: "anonymous" });
		await controller.start();
		const state = controller.getSnapshot();
		expect(state.status).toBe("anonymous");
		events().synchronize();
		await controller.retry();
		expect(controller.getSnapshot().client).toBe(state.client);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});
	it.each([
		["anonymous", 415],
		["anonymous", 500],
		["member", 404],
		["oidc", 404],
	] as const)("模式 %s 遇到 %i 时显示错误，保留重试", async (mode, status) => {
		const fetchImpl = vi.fn(async () => new Response(null, { status }));
		const { controller } = fixture(fetchImpl, { mode });
		await controller.start();
		expect(controller.getSnapshot()).toMatchObject({ status: "error", client: null });
		await controller.retry();
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});
	it("密码登录响应丢失时不能将同账号原有 Cookie 当作本次签发", async () => {
		const { controller } = fixture(async (input) => {
			if (String(input).endsWith("/me")) return json(view("alice"));
			throw new TypeError("login response lost");
		});
		await controller.start();
		await expect(controller.login({ username: "alice", password: "secret" })).rejects.toThrow("login response lost");
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", client: null });
	});
	it("浏览器未保存新 Cookie 时保持退出并提示检查站点地址", async () => {
		const { controller } = fixture(async (input) =>
			String(input).endsWith("/login") ? json(view("alice")) : rejected(401),
		);
		await controller.start();
		await expect(controller.login({ username: "alice", password: "secret" })).rejects.toMatchObject({
			messageKey: "serverErrors.cookieSessionUnconfirmed",
		});
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", client: null });
	});
	it("未知兑换结果不能接受其他标签页刚登录的账号", async () => {
		let issued = false;
		const proof = { access_token: "enterprise-proof", expires_at: view("alice").expires_at };
		const oidc = { restore: async () => proof, login: vi.fn(), refresh: vi.fn(), clear: vi.fn() };
		const { controller, events } = fixture(
			async (url) => {
				if (String(url).endsWith("/me")) return issued ? json(view("bob")) : rejected(401);
				issued = true;
				throw new TypeError("network lost");
			},
			{ mode: "oidc", oidc },
		);
		await controller.start();
		expect(controller.getSnapshot()).toMatchObject({ status: "signed-out", client: null });
		events().synchronize();
		await controller.retry();
		expect(controller.getSnapshot().member).toBeNull();
		await controller.loginWithOidc();
		expect(oidc.login).toHaveBeenCalledOnce();
	});
	it("已开启的 SSE 收到服务端撤销控制帧时锁定当前身份", async () => {
		let revoked = false;
		const { controller } = fixture(async (url) => {
			if (String(url).endsWith("/me")) return revoked ? rejected(401) : json(view("alice"));
			revoked = true;
			return new Response('event: error\ndata: {"code":"unauthorized","message":"revoked","retryable":false}\n\n', {
				headers: { "Content-Type": "text/event-stream" },
			});
		});
		await controller.start();
		await expect(controller.getSnapshot().client!.stream("events")).rejects.toMatchObject({ code: "unauthorized" });
		await vi.waitFor(() => expect(controller.getSnapshot().status).toBe("signed-out"));
		expect(controller.getSnapshot().client).toBeNull();
	});
	it("恢复、前台活动与跨页切换都使用对应会话，新身份立即取消旧请求", async () => {
		let current = view("alice");
		const ids: (string | null)[] = [];
		let oldRequest: AbortSignal | null | undefined;
		const { controller, events } = fixture(async (input, init) => {
			const path = new URL(String(input)).pathname;
			const headers = new Headers(init?.headers);
			expect(init?.credentials).toBe("include");
			expect(headers.get("authorization")).toBeNull();
			expect(headers.get("x-kit-session")).toBe("cookie");
			if (path.endsWith("/me")) return json(current);
			if (path.endsWith("/activity")) {
				ids.push(headers.get("x-kit-session-id"));
				return json(current);
			}
			if (path.endsWith("/agents")) {
				expect(headers.get("x-kit-session-id")).toBe("session_alice");
				oldRequest = init?.signal;
				return new Promise<Response>(() => {});
			}
			throw Error("unexpected path");
		});
		await controller.start();
		const old = controller.getSnapshot().client!;
		const request = old.agents().catch((error) => error);
		await vi.waitFor(() => expect(oldRequest).toBeTruthy());
		events().activity();
		events().activity();
		await vi.waitFor(() => expect(ids).toEqual(["session_alice"]));
		current = view("bob");
		events().synchronize();
		await vi.waitFor(() => expect(controller.getSnapshot().member?.username).toBe("bob"));
		expect(oldRequest?.aborted).toBe(true);
		expect(await request).toMatchObject({ name: "AbortError" });
		await expect(old.agents()).rejects.toMatchObject({ name: "AbortError" });
	});
	it("访客用独立 Cookie，密码登录和退出后不混用身份", async () => {
		let loggedIn = false;
		const { controller } = fixture(
			async (input, init) => {
				const headers = new Headers(init?.headers);
				const path = String(input).split("/").at(-1);
				expect(init?.credentials).toBe("include");
				switch (path) {
					case "me":
						return loggedIn ? json(view("alice")) : rejected(401);
					case "login":
						expect(headers.get("x-kit-session")).toBe("cookie");
						loggedIn = true;
						return json(view("alice"));
					case "logout":
						expect(headers.get("x-kit-session-id")).toBe("session_alice");
						loggedIn = false;
						return new Response(null, { status: 204 });
				}
				expect(headers.get("x-kit-session")).toBe(loggedIn ? "cookie" : null);
				expect(headers.get("x-kit-session-id")).toBe(loggedIn ? "session_alice" : null);
				return json([]);
			},
			{ mode: "anonymous" },
		);
		await controller.start();
		expect(controller.getSnapshot().status).toBe("anonymous");
		await controller.getSnapshot().client!.agents();
		await controller.login({ username: "alice", password: "secret" });
		expect(controller.getSnapshot().status).toBe("signed-in");
		await controller.getSnapshot().client!.agents();
		await controller.logout();
		await controller.getSnapshot().client!.agents();
	});
	it("待绑定仅授权首登与兑换；兑换成功响应丢失后读 Cookie 恢复，不重发兑换", async () => {
		const oidc = {
			restore: async () => ({ access_token: "kc-proof", expires_at: view("alice").expires_at }),
			login: vi.fn(),
			refresh: vi.fn(),
			clear: vi.fn(),
		};
		const posts: string[] = [];
		let linked = false;
		let issued = false;
		const { controller } = fixture(
			async (input, init) => {
				const op = String(input).split("/").at(-1)!;
				const header = new Headers(init?.headers);
				switch (op) {
					case "me":
						expect(header.get("authorization")).toBeNull();
						return issued ? json(view("alice")) : rejected(401);
					case "agents":
						expect(header.get("authorization")).toBeNull();
						expect(header.get("x-kit-session-id")).toBe("session_alice");
						return json([]);
				}
				posts.push(op);
				expect(header.get("authorization")).toBe("Bearer kc-proof");
				if (op === "onboarding") {
					linked = true;
					return json({ member: view("alice").member });
				}
				if (!linked) return rejected(403, { reason: "oidc_onboarding_required" });
				issued = true;
				throw new TypeError("response lost");
			},
			{ mode: "oidc", oidc },
		);
		const onboardingPending: boolean[] = [];
		controller.subscribe(() => {
			const state = controller.getSnapshot();
			if (state.status === "onboarding") onboardingPending.push(state.pending);
		});
		await controller.start();
		expect(controller.getSnapshot()).toMatchObject({ status: "onboarding", client: null });
		expect(onboardingPending.every((pending) => !pending)).toBe(true);
		const completion = controller.completeOidcOnboarding({ action: "skip" });
		expect(controller.getSnapshot().pending).toBe(true);
		await completion;
		expect(posts).toEqual(["exchange", "onboarding", "exchange"]);
		expect(controller.getSnapshot().status).toBe("signed-in");
		expect(oidc.clear).toHaveBeenCalled();
		await controller.getSnapshot().client!.agents();
	});
});

it("原生 SDK 将企业凭据兑换为 Kit Bearer，所有业务请求只用 Kit 凭据", async () => {
	const requests: [string, string | null][] = [];
	const member = view("alice").member;
	const expires_at = view("alice").expires_at;
	const fetchImpl: typeof fetch = async (input, init) => {
		const op = String(input).split("/").at(-1)!;
		requests.push([op, new Headers(init?.headers).get("authorization")]);
		if (op === "exchange") return json({ access_token: "kit_member_issued", token_type: "Bearer", expires_at, member });
		return op === "logout" ? new Response(null, { status: 204 }) : json([]);
	};
	const options = { baseUrl: "https://kit.example", fetchImpl };
	const previous = createKitClient({ ...options, headers: () => ({ Authorization: "Bearer old-kit-session" }) });
	expect((await previous.auth.exchangeOidc("proof")).access_token).toBe("kit_member_issued");
	const oidc = {
		restore: async () => ({ access_token: "proof", expires_at }),
		login: vi.fn(),
		refresh: vi.fn(),
		clear: vi.fn(),
	};
	const controller = createMemberAuthController({ ...options, mode: "oidc", oidc });
	controllers.push(controller);
	await controller.start();
	await controller.getSnapshot().client!.agents();
	await controller.logout();
	expect(requests).toEqual([
		["exchange", "Bearer proof"],
		["exchange", "Bearer proof"],
		["agents", "Bearer kit_member_issued"],
		["logout", "Bearer kit_member_issued"],
	]);
});
