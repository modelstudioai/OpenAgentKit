import { expect, test } from "./fixtures.ts";
import { openSessionList, seedListedAgent } from "./helpers.ts";

/**
 * i18n 冒烟（方案 §9.3）：?lang=en 直达渲染英文外壳，切换器写回 localStorage 并跨刷新保持。
 * 只断言稳定控件（语言组、搜索框、导航按钮、<html lang>），不依赖种子 Agent。
 */
test("?lang=en 直达渲染英文界面", async ({ page }) => {
	await page.goto("/plaza?lang=en");
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	await expect(page.getByRole("searchbox", { name: "Search agents" })).toBeVisible();
	await expect(page.getByRole("button", { name: "New task", exact: true })).toBeVisible();
	await openSessionList(page);
	await page.getByTestId("sidebar-user-trigger").click();
	await page.getByRole("menuitem", { name: "Language", exact: true }).click();
	await expect(page.getByRole("menuitemcheckbox", { name: "中文", exact: true })).toBeVisible();
});

test("语言切换写回本地存储并跨刷新保持", async ({ page }) => {
	await page.goto("/plaza?lang=en");
	await expect(page.locator("html")).toHaveAttribute("lang", "en");
	await openSessionList(page);
	await page.getByTestId("sidebar-user-trigger").click();
	await page.getByRole("menuitem", { name: "Language", exact: true }).click();
	await page.getByRole("menuitemcheckbox", { name: "中文", exact: true }).click();
	await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
	// 用户显式选择优先于 URL：带 ?lang=en 重载仍保持中文。
	await page.goto("/plaza?lang=en");
	await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
	await expect(page.getByRole("heading", { name: "智能体广场", exact: true })).toBeVisible();
	await expect(page.getByRole("searchbox", { name: "搜索 智能体" })).toBeVisible();
});

test("插值文本按纯文本渲染，不出现 HTML 实体", async ({ page, request }) => {
	const slug = `locale-escape-${Date.now().toString(36)}`;
	const displayName = `R&D <Ops> ${slug}`;
	await seedListedAgent(request, slug, displayName);
	await page.goto(`/chat/${slug}?lang=en`);
	await expect(page.getByText(`Chat with ${displayName}`, { exact: true })).toBeVisible();
});
