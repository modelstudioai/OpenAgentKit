import type { MemberUsageLimitView, QuotaRequestView, QuotaView } from "@openagentkit/sdk/protocol";
import { expect, test } from "./fixtures.ts";
import { ADMIN_TOKEN, seedListedAgent } from "./helpers.ts";

const adminHeaders = { authorization: `Bearer ${ADMIN_TOKEN}`, "content-type": "application/json" };

/** 播种带分类/精选的已上架条目（广场视图依赖 category/featured 字段）。 */
async function seedPlazaAgent(
	request: import("@playwright/test").APIRequestContext,
	slug: string,
	extra: { category?: string; featured?: boolean } = {},
) {
	const created = await request.post("/api/admin/agents", {
		headers: adminHeaders,
		data: { slug, display_name: slug, remote_agent_id: "agent_mock_assistant", description: `${slug} 描述`, ...extra },
	});
	if (!created.ok() && created.status() !== 409) throw new Error(`seed ${slug} failed: ${created.status()}`);
	const planRes = await request.post(`/api/admin/agents/${slug}/plan`, {
		headers: adminHeaders,
		data: { action: "listing", status: "listed" },
	});
	const { data: plan } = (await planRes.json()) as { data: { plan_id: string; confirm_token: string } };
	const listed = await request.patch(`/api/admin/agents/${slug}`, {
		headers: adminHeaders,
		data: { status: "listed", plan_id: plan.plan_id, confirm_token: plan.confirm_token },
	});
	if (!listed.ok()) throw new Error(`list ${slug} failed: ${listed.status()}`);
}

test("广场首页：卡片渲染 + 分类 tab 过滤 + 点卡进聊天", async ({ page, request, isMobile }, testInfo) => {
	if (isMobile) await page.setViewportSize({ width: 320, height: 844 });
	const writer = `plaza-writer-${Date.now()}`;
	const coder = `plaza-coder-${Date.now()}`;
	await seedPlazaAgent(request, writer, { category: "writing", featured: true });
	await seedPlazaAgent(request, coder, { category: "coding" });

	// 首页分「精选 / 全部」两块：精选固定一行带背景图的大卡，全部网格受 tab 与关键词控制。
	await page.goto("/plaza");
	await expect(page.getByRole("heading", { name: "精选", exact: true })).toBeVisible({ timeout: 15_000 });
	await expect(page.getByTestId(`plaza-featured-${writer}`)).toBeVisible();
	await expect(page.getByTestId(`plaza-card-${writer}`)).toBeVisible();

	const codingTab = page.getByTestId("plaza-tab-coding");
	await codingTab.focus();
	await page.keyboard.press("Home");
	await expect(page.getByTestId("plaza-tab-all")).toBeFocused();
	await expect(page.getByTestId("plaza-tab-all")).toHaveAttribute("aria-selected", "true");
	await codingTab.click();
	await expect(page.getByTestId(`plaza-card-${coder}`)).toBeVisible();
	await expect(page.getByTestId(`plaza-card-${writer}`)).toHaveCount(0);
	// 精选一行不随 tab 变化：分类筛选后仍保留 featured 条目。
	await expect(page.getByTestId(`plaza-featured-${writer}`)).toBeVisible();
	await page.getByRole("searchbox", { name: "搜索 智能体" }).fill("does-not-exist-in-plaza");
	await expect(page.getByRole("heading", { name: "搜索结果", exact: true })).toBeVisible();
	await expect(page.getByText("暂无数据", { exact: true })).toBeVisible();
	await page.getByRole("searchbox", { name: "搜索 智能体" }).fill("");
	await expect(page.getByTestId(`plaza-card-${coder}`)).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))
		.toBe(true);
	await page.screenshot({ path: testInfo.outputPath("plaza-light.png") });
	await page.locator("html").evaluate((element) => element.setAttribute("data-kit-theme", "dark"));
	await page.screenshot({ path: testInfo.outputPath("plaza-dark.png") });

	await page.getByTestId(`plaza-card-${coder}`).click();
	await expect(page).toHaveURL(new RegExp(`/chat/${coder}`));
	await expect(page.getByText(`和 ${coder} 聊聊`, { exact: true })).toBeVisible();
	await expect(page.getByLabel("消息输入")).toBeVisible();
});

test("广场分区标题：无精选不显示全部，有精选才显示全部", async ({ page, request }) => {
	const slug = `plaza-heading-${Date.now()}`;
	await seedPlazaAgent(request, slug, { featured: true });
	let empty = true;
	await page.route(
		(url) => url.pathname === "/api/kit/plaza",
		async (route) => {
			if (empty) await route.fulfill({ json: { data: { agents: [], featured: [], categories: [] } } });
			else await route.continue();
		},
	);
	// 沿用登录夹具解析好的后端参数，兼容独立端口的专项配置。
	const url = new URL(page.url());
	url.pathname = "/plaza";
	await page.goto(url.href);
	await expect(page.getByText("暂无数据", { exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "精选", exact: true })).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "全部", exact: true })).toHaveCount(0);
	await expect(page.getByRole("tab", { name: "全部", exact: true })).toBeVisible();

	// 不隐藏搜索结果标题，也不影响搜索与分类入口。
	await page.getByTestId("plaza-search").fill("没有匹配的条目");
	await expect(page.getByRole("heading", { name: "搜索结果", exact: true })).toBeVisible();
	await page.getByTestId("plaza-search").fill("");
	await expect(page.getByRole("heading", { name: "搜索结果", exact: true })).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "全部", exact: true })).toHaveCount(0);

	empty = false;
	await page.reload();
	await expect(page.getByRole("heading", { name: "精选", exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "全部", exact: true })).toBeVisible();
	await expect(page.getByTestId(`plaza-card-${slug}`)).toBeVisible();
});

test("兼容无成员限额的后端：展示 Credits 用量，申请提交后进入审批中", async ({ page, request, isMobile }, testInfo) => {
	if (isMobile) await page.setViewportSize({ width: 320, height: 844 });
	const slug = `quota-agent-${Date.now()}`;
	await seedListedAgent(request, slug, slug);
	await page.route(
		(url) => url.pathname === "/api/kit/usage-limits",
		(route) => route.fulfill({ json: { data: null } }),
	);
	// Credits 后端会把待审申请同时放在 quota 和请求列表中。申请仍走真实写入和读取。
	await page.route(
		(url) => url.pathname === "/api/kit/quota",
		async (route) => {
			const quota = await route.fetch();
			const requests = await request.get("/api/kit/quota/requests");
			expect(quota.ok()).toBe(true);
			expect(requests.ok()).toBe(true);
			const { data: view } = (await quota.json()) as { data: QuotaView };
			const { data: history } = (await requests.json()) as { data: QuotaRequestView[] };
			const pending = history.find((item) => item.status === "pending");
			await route.fulfill({ response: quota, json: { data: { ...view, pending_request: pending ?? null } } });
		},
	);
	await page.goto("/?view=usage");
	await expect(page.getByTestId("usage-meter")).toBeVisible({ timeout: 15_000 });

	await page.getByTestId("usage-apply-btn").click();
	const dialog = page.getByTestId("usage-apply-dialog");
	await expect(dialog).toBeVisible();
	const close = dialog.getByRole("button", { name: "关闭申请弹窗", exact: true });
	await expect(close).toBeFocused();
	await page.keyboard.press("Shift+Tab");
	await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(page.getByTestId("usage-apply-btn")).toBeFocused();
	await page.getByTestId("usage-apply-btn").click();
	await expect(dialog).toBeVisible();
	await dialog.getByTestId("usage-apply-credits").fill("500");
	await dialog.getByTestId("usage-apply-reason").fill("e2e 提额");
	await expect
		.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))
		.toBe(true);
	await page.screenshot({ path: testInfo.outputPath("usage-application.png") });
	await dialog.getByTestId("usage-apply-submit").click();

	await expect(page.getByText("审批中").first()).toBeVisible({ timeout: 10_000 });
	await expect(page.getByTestId("usage-apply-btn")).toBeDisabled();
	await page.screenshot({ path: testInfo.outputPath("usage-light.png") });
});

test("成员达到 Token 限额后保留草稿，提高限额并刷新后可继续发送", async ({ page, request }) => {
	const slug = `quota-block-${Date.now()}`;
	await seedListedAgent(request, slug, slug);
	await page.goto(`/?agent=${slug}`);
	const composer = page.getByLabel("消息输入");
	const send = page.getByRole("button", { name: "发送", exact: true });
	await composer.fill("turn one");
	await send.click();
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible({ timeout: 15_000 });
	await expect(send).toBeVisible();

	const limit = await request.get("/api/kit/usage-limits");
	expect(limit.ok()).toBe(true);
	const { data: member } = (await limit.json()) as { data: MemberUsageLimitView };
	const used = member.tokens.used;
	if (used === null || used <= 0) throw new Error("首轮发送后应有可读的成员 Token 用量");
	const setMonthlyTokens = async (monthlyTokens: number) => {
		const saved = await request.put(`/api/admin/members/${member.member_id}/usage-limit`, {
			headers: adminHeaders,
			data: { monthly_tokens: monthlyTokens, monthly_active_seconds: null },
		});
		expect(saved.ok()).toBe(true);
	};
	await setMonthlyTokens(used);
	await composer.fill("turn two");
	await send.click();
	await expect(page.getByTestId("quota-banner")).toContainText("本月 Token 已达限额");
	await expect(send).toBeDisabled();
	await expect(composer).toHaveText("turn two", { useInnerText: true });

	await setMonthlyTokens(used + 1_000);
	await page.reload();
	await expect(page.getByTestId("quota-banner")).toHaveCount(0);
	await composer.fill("turn three");
	const accepted = page.waitForResponse((res) => res.request().method() === "POST" && res.url().endsWith("/messages"));
	await send.click();
	expect((await accepted).ok()).toBe(true);
	await expect(page.getByText(/mock gateway 的流式回答/)).toHaveCount(2);
	await expect(send).toBeVisible();
});
