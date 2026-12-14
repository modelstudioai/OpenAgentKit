import { fileURLToPath } from "node:url";
import type {
	CookieMemberAuthView,
	MemberUsageLimitView,
	SessionDetail,
	SessionSummary,
} from "@openagentkit/sdk/protocol";
import type { APIRequestContext, Page, Request, Response } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { ADMIN_TOKEN, newSession, openSessionList, seedListedAgent, submitVisiblePassword } from "./helpers.ts";

const apiBase = "http://localhost:8797";
const password = "Login-E2e!2026";
function sessionHeaders(sessionId: string) {
	return { "x-kit-session": "cookie", "x-kit-session-id": sessionId };
}

function expectCookieRequest(request: Request, sessionId: string) {
	expect(request.headers()).toMatchObject(sessionHeaders(sessionId));
	expect(request.headers().authorization).toBeUndefined();
}

const screenshotDirectory = fileURLToPath(new URL("../../../.scratch/member-login-e2e/screenshots/", import.meta.url));

// 保护 Web 的公开 Provider 接线：鉴权、SSE、退出取消与下一身份隔离。
test("公开 SDK Provider：成员切换隔离旧连接、会话与草稿", { tag: "@desktop" }, async ({ page, request }) => {
	const suffix = Date.now().toString(36);
	const slug = `sdk-member-${suffix}`;
	await seedListedAgent(request, slug, `SDK 成员示例 ${suffix}`);
	for (const username of [`sdk_a_${suffix}`, `sdk_b_${suffix}`]) await createMember(request, username, username);
	await page.goto(experienceUrl({ agent: slug }));
	const first = (await (await login(page, `sdk_a_${suffix}`)).json()).data as CookieMemberAuthView;
	const input = page.getByLabel("消息输入", { exact: true });
	await expect(input).toBeVisible();
	const opened = page.waitForResponse((response) =>
		/\/api\/kit\/sessions\/[^/]+\/stream$/.test(new URL(response.url()).pathname),
	);
	const created = page.waitForResponse((response) => isResponse(response, "/api/kit/sessions", "POST"));
	await input.fill("SDK 成员 A 的消息");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	const sessionId = (await (await created).json()).data.session_id as string;
	const stream = await opened;
	expectCookieRequest(stream.request(), first.session_id);
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
	const readSession = (id: string) =>
		page.request.get(`${apiBase}/api/kit/sessions/${sessionId}`, { headers: sessionHeaders(id) });
	// 先证明 A 的资源存在，再验证 B 的访问被拒绝。
	expect((await readSession(first.session_id)).status()).toBe(200);
	await input.fill("成员 A 尚未发送的草稿");
	let closed = false;
	const markClosed = (event: Request) => {
		if (event === stream.request()) closed = true;
	};
	page.on("requestfailed", markClosed);
	page.on("requestfinished", markClosed);
	await logout(page);
	await expect.poll(() => closed).toBe(true);
	const second = (await (await login(page, `sdk_b_${suffix}`)).json()).data as CookieMemberAuthView;
	await expect(page.getByText("会话不存在", { exact: true })).toBeVisible();
	await newSession(page, slug);
	await expect(input).toBeVisible();
	await expect(input).toBeEmpty();
	await expect(page.getByText("SDK 成员 A 的消息", { exact: true })).toHaveCount(0);
	expect((await readSession(second.session_id)).status()).toBe(404);
	await input.fill("SDK 成员 B 的消息");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
});

function experienceUrl(query: { agent?: string; view?: string; lang?: string } = {}): string {
	const { agent, view, ...params } = query;
	const search = new URLSearchParams({ api: apiBase, ...params });
	const qs = search.toString();
	const path = agent ? `/chat/${agent}` : view === "usage" ? "/usage" : view ? `/${view}` : "/";
	return `http://localhost:5183${qs ? `${path}?${qs}` : path}`;
}

function isResponse(response: Response, path: string, method = "GET"): boolean {
	return new URL(response.url()).pathname === path && response.request().method() === method;
}

async function createMember(request: APIRequestContext, username: string, displayName: string): Promise<void> {
	const response = await request.post("/api/admin/members", {
		headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
		data: {
			username,
			display_name: displayName,
			password_mode: "custom",
			password,
		},
	});
	expect(response.ok()).toBe(true);
}

async function login(page: Page, username: string, value = password): Promise<Response> {
	await page.getByLabel("用户名", { exact: true }).fill(username);
	await page.getByLabel("密码", { exact: true }).fill(value);
	const response = page.waitForResponse((item) => isResponse(item, "/api/kit/auth/login", "POST"));
	await page.getByRole("button", { name: /^(密码)?登录$/ }).click();
	return response;
}

async function openAccountMenu(page: Page) {
	const account = page.getByTestId("sidebar-user-trigger");
	if (await account.isVisible()) {
		if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await account.tap();
		// 登录隔离测试要在流式更新期间稳定打开菜单。鼠标悬停交给企业登录流程覆盖。
		else await account.press("ArrowDown");
	} else await page.getByRole("button", { name: "设置", exact: true }).click();
}

async function logout(page: Page): Promise<void> {
	// 设置菜单在全局侧栏页脚：账号打开后从菜单退出，不再依赖具体视图。
	await openAccountMenu(page);
	const exit = page.getByRole("menuitem", { name: "退出登录", exact: true });
	await expect(exit).toBeVisible();
	const response = page.waitForResponse((item) => isResponse(item, "/api/kit/auth/logout", "POST"));
	if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await exit.tap();
	else await exit.press("Enter");
	expect((await response).status()).toBe(204);
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
	await expect(page.getByLabel("消息输入")).toHaveCount(0);
}

async function readUsage(page: Page): Promise<MemberUsageLimitView> {
	// 用量走深链（侧栏页脚入口同一目标）；顺带锁热力图在成员身份下渲染。
	const response = page.waitForResponse((item) => isResponse(item, "/api/kit/usage-limits"));
	await page.goto(experienceUrl({ view: "usage" }));
	const result = await response;
	expect(result.ok()).toBe(true);
	await expect(page.getByTestId("member-usage-limits")).toBeVisible();
	await expect(page.getByTestId("usage-activity")).toBeVisible();
	return ((await result.json()) as { data: MemberUsageLimitView }).data;
}

async function selectHistory(page: Page, title: string): Promise<void> {
	await openSessionList(page);
	await page
		.getByRole("navigation", { name: "最近会话", exact: true })
		.getByRole("button", { name: title, exact: true })
		.click();
}

test("成员登录：A/B 的会话、草稿、附件与用量隔离，刷新恢复并以会话 Cookie 下载", { tag: "@desktop" }, async ({
	page,
	request,
}) => {
	const suffix = Date.now().toString(36);
	const memberA = `login-a-${suffix}`;
	const memberB = `login-b-${suffix}`;
	const slug = `login-agent-${suffix}`;
	const displayA = "登录回归成员 A";
	const displayB = "登录回归成员 B";
	await createMember(request, memberA, displayA);
	await createMember(request, memberB, displayB);
	await seedListedAgent(request, slug, "登录回归 Agent");
	await page.goto(experienceUrl({ agent: slug }));
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
	const enterpriseLogin = page.getByRole("button", { name: "企业登录", exact: true });
	await expect(enterpriseLogin).toBeVisible();
	await expect(page.getByRole("button", { name: /^(密码)?登录$/ })).toBeVisible();
	await expect(page.getByLabel("消息输入")).toHaveCount(0);
	expect((await request.get("/api/kit/sessions")).status()).toBe(401);
	await page.screenshot({ path: `${screenshotDirectory}/desktop-login.png`, fullPage: true });

	const originalUrl = page.url();
	const originalPage = await page.evaluate(() => performance.timeOrigin);
	await page.locator("#login-username").fill(memberA);
	const denied = page.waitForResponse((item) => isResponse(item, "/api/kit/auth/login", "POST"));
	await submitVisiblePassword(page);
	expect((await denied).status()).toBe(401);
	await expect(page.locator("form").getByRole("alert")).toHaveText("用户名或密码错误");
	await expect(page.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
	await expect(page.getByLabel("用户名", { exact: true })).toHaveValue(memberA);
	await expect(page.getByLabel("用户名", { exact: true })).toBeEditable();
	await expect(page.getByLabel("密码", { exact: true })).toHaveValue("");
	await expect(page.getByLabel("密码", { exact: true })).toBeEditable();
	await expect(enterpriseLogin).toBeEnabled();
	expect(page.url()).toBe(originalUrl);
	expect(await page.evaluate(() => performance.timeOrigin)).toBe(originalPage);
	await page.getByLabel("密码", { exact: true }).fill(password);
	const corrected = page.waitForResponse((item) => isResponse(item, "/api/kit/auth/login", "POST"));
	await page.locator("#login-password").press("Enter");
	const responseA = await corrected;
	expect(responseA.ok()).toBe(true);
	const issuedA = ((await responseA.json()) as { data: CookieMemberAuthView }).data;
	await expect(page.getByText(displayA, { exact: true }).first()).toBeVisible();
	await expect(page.getByLabel("消息输入")).toBeVisible();
	expect(page.url()).toBe(originalUrl);
	expect(issuedA).not.toHaveProperty("access_token");
	const cookie = (await page.context().cookies(`${apiBase}/api/kit/auth/me`)).find(
		(value) => value.httpOnly && value.value.startsWith("kit_member_"),
	);
	expect(cookie?.httpOnly).toBe(true);
	expect(
		await page.evaluate(() =>
			[sessionStorage, localStorage].some((storage) =>
				Object.keys(storage).some((key) => key.startsWith("kit_member_session:")),
			),
		),
	).toBe(false);

	const marker = `成员 A 的独立报告 artifact ${suffix}`;
	const created = page.waitForResponse((item) => isResponse(item, "/api/kit/sessions", "POST"));
	const streamed = page.waitForResponse((item) =>
		/\/api\/kit\/sessions\/[^/]+\/stream$/.test(new URL(item.url()).pathname),
	);
	await page.getByLabel("消息输入").fill(marker);
	await page.getByRole("button", { name: "发送", exact: true }).click();
	const session = ((await (await created).json()) as { data: SessionDetail }).data;
	const stream = await streamed;
	expect(stream.ok()).toBe(true);
	expect(stream.headers()["content-type"]).toContain("text/event-stream");
	expectCookieRequest(stream.request(), issuedA.session_id);
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
	// 桌面正文已无公共页头与状态指示器：停止按钮消失即回合收敛。
	await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0, { timeout: 15_000 });
	// 本地成员展示月度 Token/执行时长，用真实归属及 Mock 的一轮增量证明 A/B 隔离。
	expect(await readUsage(page)).toMatchObject({
		member_id: issuedA.member.member_id,
		tokens: { used: 200 },
		active_seconds: { used: 2 },
	});

	const restored = page.waitForResponse((item) => isResponse(item, "/api/kit/auth/me"));
	await page.goto(experienceUrl({ agent: slug }));
	expect((await restored).ok()).toBe(true);
	await expect(page.getByText(displayA, { exact: true }).first()).toBeVisible();
	await selectHistory(page, marker);
	await expect(page.getByText(marker, { exact: true }).first()).toBeVisible();
	const restoredAfterReload = page.waitForResponse((item) => isResponse(item, "/api/kit/auth/me"));
	await page.reload();
	expect((await restoredAfterReload).ok()).toBe(true);
	const activeStreamResponse = page.waitForResponse((item) =>
		/\/api\/kit\/sessions\/[^/]+\/stream$/.test(new URL(item.url()).pathname),
	);
	await selectHistory(page, marker);
	const activeStream = await activeStreamResponse;
	expect(activeStream.headers()["content-type"]).toContain("text/event-stream");
	let streamClosed = false;
	const markStreamClosed = (request: Request) => {
		if (request === activeStream.request()) streamClosed = true;
	};
	page.on("requestfinished", markStreamClosed);
	page.on("requestfailed", markStreamClosed);
	await expect(page.getByText(marker, { exact: true }).first()).toBeVisible();
	const fileResponse = page.waitForResponse((item) =>
		/\/api\/kit\/files\/[^/]+\/download$/.test(new URL(item.url()).pathname),
	);
	const [download] = await Promise.all([
		page.waitForEvent("download"),
		page
			.getByRole("region", { name: "消息列表", exact: true })
			.getByRole("button", { name: "下载 mock-report.md", exact: true })
			.click(),
	]);
	const file = await fileResponse;
	expect(file.ok()).toBe(true);
	expectCookieRequest(file.request(), issuedA.session_id);
	expect(new URL(file.url()).searchParams.get("session_id")).toBe(session.session_id);
	expect(new URL(file.url()).searchParams.has("token")).toBe(false);
	expect(await download.failure()).toBeNull();
	expect(download.suggestedFilename()).toBe("mock-report.md");

	await page.getByLabel("消息输入").fill("成员 A 尚未发送的草稿");
	await page.getByRole("button", { name: "添加", exact: true }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "添加文件", exact: true }).click(),
	]);
	await chooser.setFiles({
		name: "member-a-draft.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("synthetic A attachment"),
	});
	await expect(page.getByText("member-a-draft.txt", { exact: true }).first()).toBeVisible();
	await expect(page.getByText("发送时会一并提交附件").first()).toBeVisible();
	expect(streamClosed).toBe(false);
	await logout(page);
	await expect.poll(() => streamClosed).toBe(true);
	expect(
		(await page.request.get(`${apiBase}/api/kit/auth/me`, { headers: sessionHeaders(issuedA.session_id) })).status(),
	).toBe(401);
	const listB = page.waitForResponse((item) => isResponse(item, "/api/kit/sessions"));
	const responseB = await login(page, memberB);
	expect(responseB.ok()).toBe(true);
	const issuedB = ((await responseB.json()) as { data: CookieMemberAuthView }).data;
	await expect(page.getByText(displayB, { exact: true }).first()).toBeVisible();
	const directoryB = await listB;
	expectCookieRequest(directoryB.request(), issuedB.session_id);
	// A's unavailable deep link can refresh and cancel the first B query; read the settled server result independently.
	const sessionsB = await page.request.get(`${apiBase}/api/kit/sessions`, {
		headers: sessionHeaders(issuedB.session_id),
	});
	expect(((await sessionsB.json()) as { data: SessionSummary[] }).data).toEqual([]);
	// 先等待 B 的目录完成初始化，再断言 A 的内容没有进入新身份。
	await expect(page.getByTestId("experience-sidebar")).toContainText("还没有会话记录");
	await expect(page.getByText("会话不存在", { exact: true })).toBeVisible();
	await newSession(page, slug);
	await expect(page.getByLabel("消息输入")).toBeEmpty();
	await expect(page.getByText(marker, { exact: true })).toHaveCount(0);
	await expect(page.getByText("member-a-draft.txt", { exact: true })).toHaveCount(0);
	const headers = sessionHeaders(issuedB.session_id);
	expect((await page.request.get(`${apiBase}/api/kit/sessions/${session.session_id}`, { headers })).status()).toBe(404);
	expect((await page.request.get(file.url(), { headers })).status()).toBe(404);
	expect(await readUsage(page)).toMatchObject({
		member_id: issuedB.member.member_id,
		tokens: { used: 0 },
		active_seconds: { used: 0 },
	});
	// 用量页侧栏页脚即有账号退出入口，无需先回聊天视图。
	await logout(page);
	const usageA = page.waitForResponse((item) => isResponse(item, "/api/kit/usage-limits"));
	expect((await login(page, memberA)).ok()).toBe(true);
	expect(((await (await usageA).json()) as { data: MemberUsageLimitView }).data).toMatchObject({
		member_id: issuedA.member.member_id,
		tokens: { used: 200 },
		active_seconds: { used: 2 },
	});
	await page.goto(experienceUrl({ agent: slug }));
	await selectHistory(page, marker);
	await expect(page.getByText(marker, { exact: true }).first()).toBeVisible();
	await page.screenshot({ path: `${screenshotDirectory}/desktop-member-history.png`, fullPage: true });
});

test("同一浏览器的标签页换号后，旧页面清除草稿并恢复新成员", { tag: "@desktop" }, async ({ page, request }) => {
	const suffix = Date.now().toString(36);
	const first = `tab-a-${suffix}`;
	const second = `tab-b-${suffix}`;
	const slug = `tab-agent-${suffix}`;
	await createMember(request, first, first);
	await createMember(request, second, second);
	await seedListedAgent(request, slug, "多标签页回归");
	await page.goto(experienceUrl({ agent: slug }));
	expect((await login(page, first)).ok()).toBe(true);
	const editor = page.getByLabel("消息输入", { exact: true });
	await editor.fill("第一位成员的草稿");
	const other = await page.context().newPage();
	await other.goto(experienceUrl({ agent: slug }));
	// 桌面侧栏页脚常驻展示成员名，退出入口在设置菜单内。
	await expect(other.getByText(first, { exact: true })).toBeVisible();
	await logout(other);
	await expect(editor).toHaveCount(0);
	expect((await login(other, second)).ok()).toBe(true);
	await page.bringToFront();
	await expect(page.getByText(second, { exact: true })).toBeVisible();
	await expect(editor).toBeEmpty();
	await other.close();
});

test("新任务与用量页的侧栏设置菜单可直接退出，登录态在空广场与用量深链均可达", { tag: "@desktop" }, async ({
	page,
	request,
}) => {
	const suffix = Date.now().toString(36);
	const username = `login-shell-${suffix}`;
	const displayName = "外壳退出回归成员";
	await createMember(request, username, displayName);
	// 空广场深链：登录后落新任务页，退出入口在侧栏页脚账号菜单，不依赖先进入聊天。
	await page.goto(experienceUrl());
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
	expect((await login(page, username)).ok()).toBe(true);
	await expect(page.getByTestId("agent-selector-trigger")).toBeVisible();
	// 页脚常驻展示用户名：账号打开设置菜单，退出入口在菜单内。
	await expect(page.getByText(displayName, { exact: true })).toBeVisible();
	await openAccountMenu(page);
	const plazaLogout = page.waitForResponse((item) => isResponse(item, "/api/kit/auth/logout", "POST"));
	await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();
	expect((await plazaLogout).status()).toBe(204);
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();

	// 用量深链：页脚设置菜单同样直接退出。
	expect((await login(page, username)).ok()).toBe(true);
	await readUsage(page);
	await expect(page.getByText(displayName, { exact: true })).toBeVisible();
	await openAccountMenu(page);
	const usageLogout = page.waitForResponse((item) => isResponse(item, "/api/kit/auth/logout", "POST"));
	await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();
	expect((await usageLogout).status()).toBe(204);
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
});

test("手机新任务页可从账号菜单退出登录", { tag: "@mobile" }, async ({ page, request }) => {
	const suffix = Date.now().toString(36);
	const username = `login-mobile-viewport-${suffix}`;
	await createMember(request, username, "手机外壳退出成员");
	await page.goto(experienceUrl());
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
	expect((await login(page, username)).ok()).toBe(true);
	await expect(page.getByTestId("agent-selector-trigger")).toBeVisible();
	await openSessionList(page);
	await expect(page.getByText("手机外壳退出成员", { exact: true })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
		true,
	);
	await logout(page);
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
});

test("手机成员登录：未登录不能进入体验页，登录后可对话，退出及刷新保持登录门禁", { tag: "@mobile" }, async ({
	page,
	request,
}) => {
	const suffix = Date.now().toString(36);
	const username = `login-mobile-${suffix}`;
	const slug = `mobile-agent-${suffix}`;
	await createMember(request, username, "手机回归成员");
	await seedListedAgent(request, slug, "手机登录 Agent");
	await page.goto(experienceUrl({ agent: slug }));
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
	await expect(page.getByLabel("消息输入")).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
		true,
	);
	await page.screenshot({ path: `${screenshotDirectory}/mobile-login.png`, fullPage: true });
	expect((await login(page, username)).ok()).toBe(true);
	await openSessionList(page);
	await expect(page.getByText("手机回归成员", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "关闭导航菜单", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "导航菜单", exact: true })).toHaveCount(0);
	await page.getByLabel("消息输入").fill("手机成员真实流式对话");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible();
	await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0, { timeout: 15_000 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
		true,
	);
	await page.screenshot({ path: `${screenshotDirectory}/mobile-member-chat.png`, fullPage: true });
	await openSessionList(page);
	await logout(page);
	expect(
		await page.evaluate(() => Object.keys(sessionStorage).some((key) => key.startsWith("kit_member_session:"))),
	).toBe(false);
	await page.reload();
	await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
	await expect(page.getByLabel("消息输入")).toHaveCount(0);
});

test("退出断网后再次主动登录，退出成功前不发送密码", { tag: "@desktop" }, async ({ page, request }) => {
	const username = `resume-${Date.now().toString(36)}`;
	await createMember(request, username, username);
	await page.goto(experienceUrl());
	expect((await login(page, username)).ok()).toBe(true);
	await expect(page.getByTestId("sidebar-user-trigger")).toBeVisible();
	const writes: string[] = [];
	page.on("request", (req) => {
		const path = new URL(req.url()).pathname;
		if (req.method() === "POST" && /^\/api\/kit\/auth\/log(in|out)$/.test(path)) writes.push(path.split("/").pop()!);
	});
	await page.route(`${apiBase}/api/kit/auth/logout`, (route) => route.abort("failed"), { times: 2 });
	await openAccountMenu(page);
	await page.getByRole("menuitem", { name: "退出登录", exact: true }).press("Enter");
	const alert = page.locator("form").getByRole("alert");
	await expect(alert.locator("svg")).toBeVisible();
	await expect(alert.locator("strong, button")).toHaveCount(0);
	await page.locator("#login-username").fill(username);
	await submitVisiblePassword(page);
	await expect(alert).not.toContainText("用户名或密码错误");
	expect(writes).toEqual(["logout", "logout"]);
	expect((await login(page, username)).ok()).toBe(true);
	await expect(page.getByTestId("sidebar-user-trigger")).toBeVisible();
	expect(writes).toEqual(["logout", "logout", "logout", "login"]);
});

test("首页空目录：保留邀请 slogan，草稿可编辑，仅发送键禁用并悬停提示", { tag: "@desktop" }, async ({
	page,
	request,
}) => {
	const suffix = Date.now().toString(36);
	const username = `empty-catalog-${suffix}`;
	await createMember(request, username, username);
	const catalogGate = Promise.withResolvers<void>();
	let catalogReads = 0;
	let sessionWrites = 0;
	await page.route(`${apiBase}/api/kit/agents`, async (route) => {
		catalogReads += 1;
		await catalogGate.promise;
		await route.fulfill({ json: { data: [], next_page_token: null } });
	});
	page.on("request", (item) => {
		if (item.method() === "POST" && new URL(item.url()).pathname === "/api/kit/sessions") sessionWrites += 1;
	});
	await page.goto(experienceUrl());
	expect((await login(page, username)).ok()).toBe(true);
	const input = page.getByLabel("消息输入", { exact: true });
	const send = page.getByRole("button", { name: "发送", exact: true });
	const invite = page.getByText("有什么需求尽管告诉我吧 ...", { exact: true });
	await expect.poll(() => catalogReads).toBeGreaterThan(0);
	await expect(invite).toBeVisible();
	await expect(input).toBeEditable();
	await input.fill("先写下需求，稍后再选择 Agent");
	await expect(send).toBeDisabled();
	const hoverSend = async () => {
		const box = await send.boundingBox();
		await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
	};
	try {
		// 加载中不能误报空目录；disabled 按钮也使用真实鼠标悬停验证。
		await hoverSend();
		await expect(page.getByRole("tooltip")).toHaveCount(0);
	} finally {
		await page.mouse.move(0, 0);
		catalogGate.resolve();
	}
	await expect.poll(() => page.getByTestId("agent-selector-trigger").isVisible()).toBe(true);
	await expect(invite).toBeVisible();
	await expect(page.getByText("暂无可用 Agent", { exact: true })).toHaveCount(0);
	await page.mouse.move(0, 0);
	await hoverSend();
	await expect(page.getByRole("tooltip")).toHaveText("暂无可用 Agent");
	await expect(input).toHaveText("先写下需求，稍后再选择 Agent");
	await input.press("Enter");
	await expect(input).toHaveText("先写下需求，稍后再选择 Agent");
	expect(sessionWrites).toBe(0);

	// 英文与空目录聊天深链复用同一空态组件，提示只出现在发送键的气泡中。
	await page.goto(experienceUrl({ agent: `empty-agent-${suffix}`, lang: "en" }));
	await expect(page.getByText("Tell me what you need ...", { exact: true })).toBeVisible();
	await expect(page.getByText("No agents available", { exact: true })).toHaveCount(0);
	const englishInput = page.getByLabel("Message", { exact: true });
	await expect(englishInput).toBeEditable();
	await englishInput.fill("Draft before choosing an agent");
	const englishSend = page.getByRole("button", { name: "Send", exact: true });
	await expect(englishSend).toBeDisabled();
	const englishBox = await englishSend.boundingBox();
	await page.mouse.move(englishBox!.x + englishBox!.width / 2, englishBox!.y + englishBox!.height / 2);
	await expect(page.getByRole("tooltip")).toHaveText("No agents available");
	expect(sessionWrites).toBe(0);
});

test("中英文登录布局：语言入口固定、标题单行、宽表单与海报保持一屏", { tag: "@desktop" }, async ({ page }) => {
	for (const viewport of [
		{ width: 1280, height: 720 },
		{ width: 1024, height: 600 },
		{ width: 320, height: 640 },
	]) {
		await page.setViewportSize(viewport);
		await page.goto(experienceUrl({ lang: "zh-CN" }));
		await expect(page.locator('label[for="login-username"]')).toHaveText("用户名");
		const username = page.locator("#login-username");
		const passwordInput = page.locator("#login-password");
		await expect(username).toHaveAttribute("placeholder", "请输入用户名");
		await expect(passwordInput).toHaveAttribute("placeholder", "请输入密码");
		await passwordInput.fill("Layout-Only!2026");
		await page.getByRole("button", { name: "显示密码", exact: true }).click();
		await expect(passwordInput).toHaveAttribute("type", "text");
		await page.getByRole("button", { name: "隐藏密码", exact: true }).click();
		await expect(passwordInput).toHaveAttribute("type", "password");
		const formBeforeSwitch = await page.locator("form").boundingBox();
		await page.getByRole("button", { name: "切换到English", exact: true }).click();
		await expect(page.locator('label[for="login-username"]')).toHaveText("Username");
		await expect(page.getByRole("heading", { name: "Welcome", exact: true })).toBeVisible();
		await expect(username).toHaveAttribute("placeholder", "Enter your username");
		await expect(passwordInput).toHaveAttribute("placeholder", "Enter your password");
		await expect(passwordInput).toHaveValue("Layout-Only!2026");
		await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
		await expect(page.getByRole("button", { name: "Enterprise SSO", exact: true })).toBeVisible();
		const switcher = page.getByRole("button", { name: "Switch to 中文", exact: true });
		await expect(switcher).toBeVisible();
		expect(await switcher.evaluate((element) => element.closest("form"))).toBeNull();
		const switcherBox = await switcher.boundingBox();
		expect(switcherBox!.y).toBeLessThanOrEqual(24);
		expect(viewport.width - switcherBox!.x - switcherBox!.width).toBeLessThanOrEqual(24);
		const formAfterSwitch = await page.locator("form").boundingBox();
		expect(Math.abs(formAfterSwitch!.y - formBeforeSwitch!.y)).toBeLessThanOrEqual(1);
		const layout = await page.evaluate(() => {
			const heading = document.querySelector<HTMLHeadingElement>("#member-login-heading")!;
			const input = document.querySelector<HTMLInputElement>("#login-username")!;
			const range = document.createRange();
			range.selectNodeContents(heading);
			const heroLines = Array.from(document.querySelectorAll(".kit-login-hero p"), (paragraph) => {
				const textRange = document.createRange();
				textRange.selectNodeContents(paragraph);
				return textRange.getClientRects().length;
			});
			return {
				headingLines: range.getClientRects().length,
				headingWidth: heading.getBoundingClientRect().width,
				headingSize: Number.parseFloat(getComputedStyle(heading).fontSize),
				formWidth: heading.closest("form")!.getBoundingClientRect().width,
				inputWidth: input.getBoundingClientRect().width,
				buttonWidth: document.querySelector('button[type="submit"]')!.getBoundingClientRect().width,
				shadow: getComputedStyle(input.form!).boxShadow,
				labelHeight: input.labels![0]!.getBoundingClientRect().height,
				placeholderSize: Number.parseFloat(getComputedStyle(input, "::placeholder").fontSize),
				inputSize: Number.parseFloat(getComputedStyle(input).fontSize),
				heroLines,
				scrollWidth: document.documentElement.scrollWidth,
				scrollHeight: document.documentElement.scrollHeight,
			};
		});
		expect(layout.headingLines).toBe(1);
		expect(layout.headingSize).toBe(36);
		expect(layout.headingWidth).toBeLessThanOrEqual(layout.formWidth);
		expect(layout.inputWidth).toBeLessThanOrEqual(384);
		expect(layout.buttonWidth).toBeCloseTo(layout.inputWidth, 0);
		expect(layout.shadow).toBe("none");
		expect(layout.labelHeight).toBeLessThanOrEqual(1);
		expect(layout.placeholderSize).toBeLessThan(layout.inputSize);
		expect(layout.scrollWidth).toBeLessThanOrEqual(viewport.width);
		expect(layout.scrollHeight).toBeLessThanOrEqual(viewport.height);
		if (viewport.width >= 1024) expect(layout.heroLines).toEqual(Array(7).fill(1));
		if (viewport.width === 1280) {
			expect(layout.inputWidth).toBe(384);
			await page.screenshot({ path: `${screenshotDirectory}/desktop-login-en.png`, fullPage: true });
		}
		await switcher.click();
		await expect(page.getByRole("heading", { name: "欢迎使用", exact: true })).toBeVisible();
		const formAfterReturn = await page.locator("form").boundingBox();
		expect(Math.abs(formAfterReturn!.y - formBeforeSwitch!.y)).toBeLessThanOrEqual(1);
	}
});

for (const legacyResponse of [false, true]) {
	const responseName = legacyResponse ? "旧版无错误键" : "带错误键";
	test(`英文登录页的凭据错误按界面语言提示（${responseName}）`, { tag: "@desktop" }, async ({ page, request }) => {
		const username = `login-en-${Date.now().toString(36)}`;
		await createMember(request, username, username);
		if (legacyResponse) {
			await page.route(`${apiBase}/api/kit/auth/login`, async (route) => {
				const response = await route.fetch();
				expect(response.status()).toBe(401);
				const json = await response.json();
				delete json.error.message_key;
				await route.fulfill({ response, json });
			});
		}
		await page.goto(experienceUrl({ lang: "en" }));
		await expect(page.locator("html")).toHaveAttribute("lang", "en");
		await page.getByLabel("Username", { exact: true }).fill(username);
		await submitVisiblePassword(page, "en");
		await expect(page.locator("form").getByRole("alert")).toHaveText("Incorrect username or password");
		await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
	});
}
