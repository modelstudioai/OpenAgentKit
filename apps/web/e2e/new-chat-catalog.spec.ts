import { expect, test } from "./fixtures.ts";

const isCatalogUrl = (url: URL) => url.pathname === "/api/kit/agents";

function newTaskUrl(baseURL: string | undefined, webUrl: unknown) {
	const url = new URL("/", String(webUrl ?? baseURL));
	if (baseURL) url.searchParams.set("api", baseURL);
	url.searchParams.set("lang", "zh-CN");
	return url.href;
}

test("新任务目录为空时可打开选择器并编辑草稿", async ({ page, baseURL, isMobile }, info) => {
	await page.route(isCatalogUrl, (route) => route.fulfill({ json: { data: [] } }));
	const [catalog] = await Promise.all([
		page.waitForResponse((response) => isCatalogUrl(new URL(response.url()))),
		page.goto(newTaskUrl(baseURL, info.project.metadata.webUrl)),
	]);
	expect(catalog.ok()).toBe(true);

	const trigger = page.getByTestId("agent-selector-trigger");
	await expect(trigger).toHaveAccessibleName("选择智能体", { timeout: 6000 });
	await expect(trigger).toHaveAttribute("aria-expanded", "false");
	const input = page.getByLabel("消息输入", { exact: true });
	await input.fill("选好智能体后发送这条草稿");
	const send = page.getByRole("button", { name: "发送", exact: true });
	await expect(send).toBeDisabled();

	await trigger.click();
	await expect(trigger).toHaveAttribute("aria-expanded", "true");
	const panel = page.getByTestId("agent-selector-panel");
	await expect(panel.getByTestId("agent-selector-empty")).toHaveText("暂无可用 Agent");
	await expect(panel.getByRole("option")).toHaveCount(0);
	await expect(panel.getByRole("textbox", { name: "搜索助手" })).toHaveCount(0);
	if (isMobile) await trigger.tap();
	else await page.keyboard.press("Escape");
	await expect(panel).toHaveCount(0);
	await expect(input).toHaveText("选好智能体后发送这条草稿", { useInnerText: true });
	if (!isMobile) {
		await expect(trigger).toBeFocused();
		const button = await send.boundingBox();
		if (!button) throw new Error("发送按钮不可见");
		await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
		await expect(page.getByRole("tooltip")).toHaveText("暂无可用 Agent");
	}
});

test("首次加载智能体目录时可提前输入，加载结束后保留草稿", async ({ page, baseURL }, info) => {
	const release = Promise.withResolvers<void>();
	await page.route(isCatalogUrl, async (route) => {
		await release.promise;
		await route.fulfill({ json: { data: [] } });
	});
	const input = page.getByLabel("消息输入", { exact: true });
	try {
		await page.goto(newTaskUrl(baseURL, info.project.metadata.webUrl));
		await expect(page.getByTestId("agent-selector-skeleton")).toBeVisible();
		await expect(page.getByTestId("agent-selector-trigger")).toHaveCount(0);
		await input.fill("目录加载期间输入的草稿");
		await expect(page.getByRole("button", { name: "发送", exact: true })).toBeDisabled();
	} finally {
		release.resolve();
	}
	await expect(page.getByTestId("agent-selector-trigger")).toBeVisible();
	await expect(input).toHaveText("目录加载期间输入的草稿", { useInnerText: true });
});
