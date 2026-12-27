import { expect, test } from "./fixtures.ts";
import { seedListedAgent, seedPresetAgent, selectProcessDisplay } from "./helpers.ts";

test("执行过程偏好：历史即时切换、刷新、审批与草稿", async ({ page, request }, info) => {
	await seedListedAgent(request);
	await page.goto("/chat/e2e-agent");
	const sends: string[] = [];
	page.on("request", (req) => {
		if (req.method() === "POST" && /\/(messages|tool-approvals)$/.test(req.url()))
			sends.push(new URL(req.url()).pathname.split("/").at(-1)!);
	});
	const input = page.getByLabel("消息输入");
	const send = page.getByRole("button", { name: "发送", exact: true });
	await input.fill("写一份报告 artifact");
	await send.click();
	const runs = page.getByRole("group", { name: "执行过程", exact: true });
	const last = runs.last().locator("> summary");
	await expect(last).toContainText("已执行");
	await expect(send).toBeVisible();
	await input.fill("切换显示时保留草稿");
	await expect(send).toBeEnabled();
	await selectProcessDisplay(page, "compact", info.outputPath("settings.png"));
	await expect(input).toHaveText("切换显示时保留草稿");
	await expect(runs.first().locator("> summary")).toContainText("查看思考");
	await expect(last).toContainText("查看过程");
	await expect(last).toContainText("云端");
	await expect(last).not.toContainText("echo");
	await expect(page.getByRole("button", { name: /mock-report\.md/ }).first()).toBeVisible();
	await last.press("Enter");
	await expect(page.getByText("echo", { exact: true }).first()).toBeVisible();
	await page.reload();
	await expect(last).toContainText("查看过程");
	await expect(runs.last()).not.toHaveAttribute("open", "");
	await page.screenshot({ path: info.outputPath("compact.png"), animations: "disabled" });
	await input.fill("approval");
	await send.click();
	const read = page.getByRole("region", { name: "工具审批 read_file", exact: true });
	await expect(read).toBeVisible();
	await read.getByRole("button", { name: "允许", exact: true }).click();
	const write = page.getByRole("region", { name: "工具审批 write_file", exact: true });
	await expect(write).toBeVisible();
	await input.fill("审批期间保留");
	await selectProcessDisplay(page, "detailed");
	await expect(input).toHaveText("审批期间保留");
	await expect(runs.first().locator("> summary")).toContainText("已执行");
	await write.getByRole("button", { name: "拒绝", exact: true }).click();
	await expect(send).toBeEnabled();
	expect(sends).toEqual(["messages", "messages", "tool-approvals", "tool-approvals"]);
});

test("执行过程偏好：未授权的本机写入显示需重发，展开也不宣称已执行", async ({ page, request }, info) => {
	const slug = `display-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	await selectProcessDisplay(page, "compact");
	await page.getByLabel("消息输入").fill("请用本机工具写入测试文件");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	await expect(page.getByRole("status").filter({ hasText: "文件和终端请求须在发送前授权" })).toBeVisible();
	const run = page.getByRole("group", { name: "执行过程", exact: true }).last();
	await expect(run.locator("> summary")).toContainText("需重新发送");
	await run.locator("> summary").click();
	await expect(run.locator("[data-tool-source=local]").locator("..")).toContainText("需重新发送");
	await expect(run).not.toContainText("正在修改文件");
	await page.getByRole("button", { name: "停止本轮", exact: true }).click();
	await expect(run.locator("> summary")).not.toContainText("需重新发送");
});
