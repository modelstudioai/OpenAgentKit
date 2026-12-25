import { expect, test } from "./fixtures.ts";
import { newSession, openSessionList, pageSessionId, seedListedAgent } from "./helpers.ts";

test.beforeEach(async ({ request, page }) => {
	await page.addInitScript(() => localStorage.setItem("kit.locale", "zh-CN"));
	await seedListedAgent(request);
});

test("会话生命周期：建会话请求在途时离开聊天会取消发送", async ({ page }) => {
	const release = Promise.withResolvers<void>();
	await page.route("**/api/kit/sessions", async (route) => {
		if (route.request().method() !== "POST") return route.fallback();
		await release.promise;
		await route.continue();
	});
	await page.goto("/chat/e2e-agent");
	await page.getByLabel("消息输入").fill("离开聊天前的消息");
	try {
		const [creating] = await Promise.all([
			page.waitForRequest(
				(request) => new URL(request.url()).pathname === "/api/kit/sessions" && request.method() === "POST",
			),
			page.getByRole("button", { name: "发送", exact: true }).click(),
		]);
		await openSessionList(page);
		const [cancelled] = await Promise.all([
			page.waitForEvent("requestfailed", { predicate: (request) => request === creating, timeout: 5000 }),
			page.getByTestId("sidebar-nav-plaza").click(),
		]);
		expect(cancelled.failure()?.errorText).toBe("net::ERR_ABORTED");
	} finally {
		release.resolve();
	}
	await expect(page.getByRole("heading", { name: "智能体广场", exact: true })).toBeVisible();
	await expect(page).not.toHaveURL(/\/chat\/.+\/.+/);
});

test("会话生命周期：首次发送被拒后保留草稿，并在原会话重试", async ({ page }) => {
	const draft = "首次发送需要重试的草稿";
	await page.route(
		"**/api/kit/sessions/*/messages",
		(route) => route.fulfill({ status: 409, json: { error: { code: "conflict", message: "首次发送被拒" } } }),
		{ times: 1 },
	);
	await page.goto("/chat/e2e-agent");
	const input = page.getByLabel("消息输入");
	const send = page.getByRole("button", { name: "发送", exact: true });
	await input.fill(draft);
	await send.click();
	await expect(page).toHaveURL(/\/chat\/.+\/.+/);
	await expect(page.getByRole("alert")).toContainText("消息发送失败");
	await expect(input).toHaveText(draft);
	const session = pageSessionId(page);
	const [accepted] = await Promise.all([
		page.waitForResponse((response) => new URL(response.url()).pathname === `/api/kit/sessions/${session}/messages`),
		send.click(),
	]);
	expect(accepted.ok()).toBe(true);
	expect(accepted.request().postDataJSON()).toMatchObject({ text: draft });
	await expect(input).toBeEmpty();
	expect(pageSessionId(page)).toBe(session);
});

test("会话生命周期：离开聊天后，侧栏收敛后台回合的生成状态", async ({ page, request }) => {
	const title = "后台回合状态";
	const created = await request.post("/api/kit/sessions", { data: { agent_slug: "e2e-agent", title } });
	expect(created.ok()).toBe(true);
	const { data: session } = await created.json();
	let status = "running";
	// 只固定这一行的索引相位，避免模拟网关在打开广场前已结束，覆盖真实的目录加载和轮询。
	await page.route(
		(url) => url.pathname === "/api/kit/sessions",
		async (route) => {
			if (route.request().method() !== "GET") return route.fallback();
			const response = await route.fetch();
			const body: { data: { session_id: string; status?: string }[] } = await response.json();
			await route.fulfill({
				response,
				json: {
					...body,
					data: body.data.map((row) => (row.session_id === session.session_id ? { ...row, status } : row)),
				},
			});
		},
	);
	await page.goto(`/chat/e2e-agent/${session.session_id}`);
	await expect(page.getByLabel("消息输入")).toBeVisible();
	await openSessionList(page);
	await page.getByTestId("sidebar-nav-plaza").click();
	await expect(page.getByRole("heading", { name: "智能体广场", exact: true })).toBeVisible();
	await openSessionList(page);
	const row = page.getByTestId("session-directory-scroll").locator(`[data-session-row="${session.session_id}"]`);
	const running = row.getByRole("img", { name: "生成中", exact: true });
	await expect(running).toBeVisible();
	status = "completed";
	await expect(running).toHaveCount(0);
	await expect(row.getByRole("button", { name: title, exact: true })).toBeVisible();
});

test("会话归档与删除：两段式确认闸门 + 列表刷新", async ({ page }, testInfo) => {
	await page.goto("/chat/e2e-agent");
	await page.getByLabel("消息输入").fill("lifecycle case");
	await page.getByRole("button", { name: "发送" }).click();
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible({ timeout: 15_000 });
	await newSession(page);
	await openSessionList(page);
	const viewport = page.viewportSize();
	const desktop = (viewport?.width ?? 1280) >= 768;
	// 已展开分组会去重最近会话。无论会话在哪个分区，都通过稳定行标识定位。
	const sidebar = page.getByTestId("session-directory-scroll");
	const title = sidebar.getByRole("button", { name: "lifecycle case", exact: true }).first();
	// 操作按钮必须锚定在标题所在的行：库里还有其它会话时，“第一个更多操作”不属于本行，Tab 焦点断言会假失败。
	const actions = title
		.locator("xpath=ancestor::div[@data-session-row]")
		.getByRole("button", { name: "更多操作", exact: true });
	// 显隐在操作槽上，触发按钮保持 opacity:1；断言槽位而不是按钮，避免把父级透明度误判为按钮样式。
	const actionSlot = actions.locator("xpath=..");
	const archiveItem = page.getByRole("menuitem", { name: "归档", exact: true });
	if (desktop) {
		// 未选中行只在悬停或键盘聚焦时展示操作，真实透明度不能用 toBeVisible 代替。
		await page.getByLabel("消息输入").focus();
		await page.getByLabel("消息输入").hover();
		await expect(actionSlot).toHaveCSS("opacity", "0");
		await title.hover();
	}
	// 触屏不做 hover，操作也必须直接可见。
	await expect(actionSlot).toHaveCSS("opacity", "1");
	await page.screenshot({ path: testInfo.outputPath("session-sidebar.png") });

	// 桌面先走键盘入口，触屏直接点行尾操作。两种入口都要经过同一个确认闸门。
	if (desktop) {
		await title.focus();
		await expect(title).toBeFocused();
		await title.press("Tab");
		await expect(actions).toBeFocused();
		await expect(actionSlot).toHaveCSS("opacity", "1");
		await page.keyboard.press("Enter");
		await expect(archiveItem).toBeVisible();
		await archiveItem.press("Enter");
		await expect(page.getByRole("alertdialog", { name: "归档会话" })).toBeVisible();
		await page.getByRole("alertdialog", { name: "归档会话" }).getByRole("button", { name: "取消" }).click();
		await expect(page.getByRole("alertdialog", { name: "归档会话" })).toHaveCount(0);
		await expect(sidebar.getByRole("textbox", { name: "重命名会话", exact: true })).toHaveCount(0);
		await title.hover();
	}
	await actions.click();
	await archiveItem.click();
	await expect(page.getByRole("alertdialog", { name: "归档会话" })).toBeVisible();
	if (desktop) {
		// 切换布局不能把尚待用户确认的 plan 藏进关闭的移动抽屉。
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(page.getByRole("button", { name: "打开导航菜单", includeHidden: true })).toBeAttached();
		await expect(page.getByRole("alertdialog", { name: "归档会话" })).toBeVisible();
	}
	const archiveDialog = page.getByRole("alertdialog", { name: "归档会话" });
	const archiveRequest = Promise.withResolvers<void>();
	await page.route(
		"**/api/kit/sessions/*/archive",
		async (route) => {
			await archiveRequest.promise;
			await route.continue();
		},
		{ times: 1 },
	);
	try {
		await archiveDialog.getByRole("button", { name: "确认", exact: true }).click();
		const busy = archiveDialog.locator('button[aria-busy="true"]');
		await expect(busy).toBeDisabled();
		await expect(busy.locator("svg")).toBeVisible();
		await expect(busy).toBeInViewport({ ratio: 1 });
	} finally {
		archiveRequest.resolve();
	}
	await expect(page.getByRole("alertdialog", { name: "归档会话" })).toHaveCount(0, { timeout: 10_000 });
	if (desktop && viewport) await page.setViewportSize(viewport);
	await openSessionList(page);
	// 目录只承载可见会话：归档已执行，侧栏不再有该行。
	await expect(title).toHaveCount(0, { timeout: 10_000 });
	if (!desktop) {
		const drawer = page.getByRole("dialog", { name: "导航菜单", exact: true });
		await drawer.getByRole("button", { name: "关闭导航菜单", exact: true }).click();
		await expect(drawer).toBeHidden();
	}

	// 删除：第二个会话行走同一套菜单，确认后本地索引移除，侧栏不再有该会话
	await page.getByLabel("消息输入").fill("lifecycle second");
	await page.getByRole("button", { name: "发送" }).click();
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible({ timeout: 15_000 });
	await newSession(page);
	await openSessionList(page);
	await expect(sidebar.getByRole("button", { name: "lifecycle second", exact: true })).toBeVisible();
	await sidebar
		.getByRole("button", { name: "lifecycle second", exact: true })
		.locator("xpath=ancestor::div[@data-session-row]")
		.getByRole("button", { name: "更多操作", exact: true })
		.click();
	await page.getByRole("menuitem", { name: "永久删除", exact: true }).click();
	await expect(page.getByRole("alertdialog", { name: "删除会话" })).toBeVisible();
	const deleteDialog = page.getByRole("alertdialog", { name: "删除会话" });
	await deleteDialog.getByRole("button", { name: "确认" }).click();
	await expect(deleteDialog).toBeHidden();
	await openSessionList(page);
	await expect(sidebar.getByRole("button", { name: "lifecycle second", exact: true })).toHaveCount(0, {
		timeout: 10_000,
	});
});
