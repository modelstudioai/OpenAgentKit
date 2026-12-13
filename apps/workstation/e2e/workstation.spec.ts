import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { target, unpackWorkstation } from "../../../scripts/kit/workstation-runtime-fixture.mjs";

test("recovers a lost publication response and resumes listing and chat after reload", async ({ page }) => {
	const archive = fileURLToPath(
		new URL(`../../../.scratch/web-runtime/openagentkit-web-${target}.tgz`, import.meta.url),
	);
	const fixture = await unpackWorkstation(archive);
	let runtime = await fixture.start();
	try {
		await page.emulateMedia({ colorScheme: "light" });
		await page.goto(runtime.launch);
		await expect(page.getByRole("heading", { name: "我的智能体" })).toBeVisible();
		await expect(page.getByTestId("experience-sidebar")).toBeVisible();
		await expect(page.getByTestId("brand-name")).toContainText("演示模式");
		await expect(page.getByTestId("sidebar-new-chat")).toHaveText("新任务");
		await expect(page.getByTestId("plaza-search")).toBeVisible();
		await expect(page.getByTestId("plaza-tabs")).toBeVisible();
		await expect(page.getByText("还没有智能体")).toBeVisible();
		expect(new URL(page.url()).hash).toBe("");
		const createAgent = page.getByRole("button", { name: "新建智能体", exact: true });
		await expect(createAgent).toHaveCSS("background-color", "rgb(23, 23, 23)");
		await createAgent.click();
		await page.getByLabel("名称").fill("浏览器助手");
		await page.getByLabel("模型 ID").fill("qwen-plus");
		await page.getByLabel("系统提示词").fill("协助完成任务");
		await page.getByRole("button", { name: "保存草稿" }).click();
		await expect(page.getByText("草稿已保存")).toBeVisible();
		await page.reload();
		await expect(page.getByLabel("系统提示词")).toHaveValue("协助完成任务");

		let sends = 0;
		await page.route("**/api/personal/drafts/*/publish", async (route) => {
			sends += 1;
			const accepted = await route.fetch();
			expect(accepted.status()).toBe(202);
			await route.abort();
		});
		await page.getByRole("button", { name: "预览发布" }).click();
		await expect(page.getByRole("alertdialog", { name: "发布演示智能体" })).toBeVisible();
		await page.getByRole("button", { name: "确认发布" }).click();
		await expect(page.getByRole("button", { name: "加入我的智能体", exact: true })).toBeVisible();
		expect(sends).toBe(1);

		await page.route("**/api/personal/drafts/*/listing", (route) => route.abort(), { times: 1 });
		await page.getByRole("button", { name: "加入我的智能体", exact: true }).click();
		await page.getByRole("button", { name: "确认加入" }).click();
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await page.reload();
		await expect(page.getByText("待加入我的智能体")).toBeVisible();
		await page.getByRole("button", { name: "加入我的智能体", exact: true }).click();
		await page.getByRole("button", { name: "确认加入" }).click();
		await expect(page.getByTestId("sidebar-nav-plaza")).toBeVisible();
		await expect(page.getByRole("button", { name: "关闭资源面板" })).toBeVisible();
		await page.getByTestId("sidebar-new-chat").click();
		await expect(page.getByTestId("agent-selector-trigger")).toContainText("浏览器助手");
		const sender = page.locator("[contenteditable=true]");
		await sender.fill("验证工作台会话");
		await sender.press("Enter");
		await expect(page.getByText(/这是 mock gateway 的流式回答/)).toBeVisible();
		await expect(page.getByText("内容由AI生成，仅供参考")).toBeVisible();
		const session = page.getByTestId("recent-sessions").getByRole("button", { name: "验证工作台会话", exact: true });
		await expect(session).toBeVisible();
		await expect(page.getByRole("button", { name: /停止/ })).toHaveCount(0);

		expect(await runtime.stop()).toBe(0);
		runtime = await fixture.start();
		await page.goto(runtime.launch);
		await expect(page.getByTestId(/^plaza-card-/)).toContainText("浏览器助手");
		await page.getByTestId("sidebar-search-trigger").click();
		const search = page.getByRole("dialog", { name: "搜索任务" });
		await search.getByRole("option", { name: /验证工作台会话/ }).click();
		await expect(page.getByText(/这是 mock gateway 的流式回答/)).toBeVisible();
		expect(sends).toBe(1);
	} finally {
		await runtime.stop();
		await fixture.dispose();
	}
});
