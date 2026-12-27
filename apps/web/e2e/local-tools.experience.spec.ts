import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { seedListedAgent, seedPresetAgent, selectProcessDisplay } from "./helpers.ts";

// 连接码和本机令牌只在测试进程与临时浏览器上下文中传递。
test.use({ trace: "off" });

async function availablePort() {
	const probe = createServer();
	probe.listen(0, "127.0.0.1");
	await once(probe, "listening");
	const address = probe.address();
	probe.close();
	await once(probe, "close");
	if (!address || typeof address === "string") throw new Error("无可用的本机端口");
	return String(address.port);
}

async function checkApprovalButtons(card: Locator, labels: string[], stopLabel?: string) {
	// 本机的停止操作与四个授权决定分开。云端仍为单行两键。
	const buttons = stopLabel
		? card.locator('[data-testid="local-tools-deny"], [data-testid^="local-tools-allow"]')
		: card.getByRole("button");
	await expect(buttons).toHaveText(labels);
	const columns =
		stopLabel && (await card.evaluate(() => !matchMedia("(min-width: 40rem)").matches)) ? 2 : labels.length;
	const sizes = await buttons.evaluateAll((items) =>
		items.map((item) => {
			const rect = item.getBoundingClientRect();
			return {
				width: rect.width,
				height: rect.height,
				top: rect.top,
				left: rect.left,
				font: getComputedStyle(item).fontSize,
				fits:
					item.scrollWidth <= item.clientWidth &&
					item.scrollHeight <= item.clientHeight &&
					rect.right <= innerWidth &&
					rect.left >= 0,
			};
		}),
	);
	if (stopLabel) {
		const stop = card.getByRole("button", { name: stopLabel, exact: true });
		await expect(stop).toBeVisible();
		expect(await stop.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(sizes[0]!.top);
	}
	for (const [index, size] of sizes.entries()) {
		expect(size.fits).toBe(true);
		expect(size.font).toBe(sizes[0]?.font);
		expect(Math.abs(size.width - sizes[0]!.width)).toBeLessThan(1);
		const start = sizes[index - (index % columns)]!;
		for (const key of ["height", "top"] as const) expect(Math.abs(size[key] - start[key])).toBeLessThan(1);
		if (index % columns) expect(size.left).toBeGreaterThan(sizes[index - 1]!.left);
		if (index >= columns) {
			const above = sizes[index - columns]!;
			expect(size.top).toBeGreaterThanOrEqual(above.top + above.height);
			expect(Math.abs(size.left - above.left)).toBeLessThan(1);
		}
	}
}

async function confirmPermission(page: Page, scope: "turn" | "session", cancel = false) {
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toHaveAccessibleName(scope === "turn" ? /本轮/ : /当前会话/);
	await expect(dialog).toContainText(scope === "turn" ? /结束后恢复/ : /切换.*刷新.*断开/);
	await expect(dialog).toContainText(/当前授权的文件写入.*终端命令.*MCP.*Skill/);
	await expect(dialog).toContainText("写入保护");
	await expect(dialog).toContainText("工作目录以外");
	const name = cancel ? "取消" : scope === "turn" ? "本轮允许" : "会话允许";
	await dialog.getByRole("button", { name, exact: true }).click();
	await expect(dialog).toHaveCount(0);
}

async function selectPermission(page: Page, mode: "ask" | "turn" | "session") {
	const trigger = page.getByTestId("local-permission-trigger");
	await trigger.click();
	await page.getByTestId(`local-permission-${mode}`).click();
	if (mode !== "ask") await confirmPermission(page, mode);
	await expect(trigger).toHaveAccessibleName(
		`本地工具执行权限 · ${{ ask: "每次确认", turn: "本轮自动", session: "当前会话自动" }[mode]}`,
	);
}

async function startCli(page: Page, info: TestInfo, args: string[] = [], folder = "workspace") {
	const workspace = info.outputPath(folder);
	const home = info.outputPath("home");
	await Promise.all([mkdir(workspace, { recursive: true }), mkdir(home, { recursive: true })]);
	const port = await availablePort();
	const bin = fileURLToPath(new URL("../../../packages/local-tools/dist/bin.js", import.meta.url));
	const cli = spawn(
		process.execPath,
		[bin, "start", "--origin", new URL(page.url()).origin, "--port", port, "--workspace", workspace, ...args],
		{
			env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH },
		},
	);
	let code = "";
	cli.stdout.on("data", (chunk) => {
		code = /(?:连接码|Connection code) (\d{8})/.exec(chunk.toString())?.[1] ?? code;
	});
	return {
		workspace,
		async connect() {
			await page.getByTestId("local-tools-trigger").click();
			await expect.poll(() => code.length).toBe(8);
			await page.getByTestId("local-tools-port").fill(port);
			const command = page.getByTestId("local-tools-cli-command");
			await expect(command).toContainText("pnpm install --frozen-lockfile");
			await expect(command).toContainText("pnpm --filter @openagentkit/local-tools build");
			await expect(command).toContainText(
				`node packages/local-tools/dist/bin.js start --origin "${new URL(page.url()).origin}"`,
			);
			await expect(command).toContainText(`--workspace . --port ${port}`);
			await page.getByTestId("local-tools-code").fill(code);
			code = "";
			await page.getByTestId("local-tools-connect").click();
			await expect(page.getByTestId("local-tools-included")).toBeVisible();
			await expect(page.getByTestId("local-tools-enable")).toBeEnabled();
		},
		async close() {
			if (cli.exitCode === null && cli.kill()) await once(cli, "exit");
		},
	};
}

// 只统计 Kit 与本机 CLI 的请求次数，不记录本机连接码、令牌或工具正文。
function observeLocalTools(page: Page) {
	const counts = { updates: 0, outputs: 0, executions: 0 };
	page.on("request", (req) => {
		const { hostname, pathname: path } = new URL(req.url());
		if (path.endsWith("/local-tools") && req.method() === "PUT") counts.updates++;
		if (path.endsWith("/local-tools/outputs") && req.method() === "POST") counts.outputs++;
		if (hostname === "127.0.0.1" && path === "/rpc" && req.method() === "POST" && req.postDataJSON()?.op === "execute")
			counts.executions++;
	});
	return counts;
}

async function expectToolMode(page: Page, mode: "preset" | "unsupported") {
	const response = await page.waitForResponse(
		(res) => res.request().method() === "GET" && new URL(res.url()).pathname.endsWith("/local-tools"),
	);
	expect(response.status()).toBe(200);
	expect((await response.json()).data).toMatchObject({ mode, pending: expect.any(Array) });
}

test("本地工具审批：CLI 首发绑定、刷新暂停旧请求、允许和拒绝、本轮自动与断开", async ({
	page,
	request,
	isMobile,
}, info) => {
	const slug = `tools-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	const requests = observeLocalTools(page);
	await page.goto(`/chat/${slug}`);
	const cli = await startCli(page, info);
	const { workspace } = cli;
	try {
		const trigger = page.getByTestId("local-tools-trigger");
		const input = page.getByLabel("消息输入", { exact: true });
		const send = page.getByRole("button", { name: "发送", exact: true });
		const approval = page.getByTestId("local-tools-approval");
		const target = join(workspace, "kit-local-demo.txt");
		async function connect(english = false) {
			await cli.connect();
			await expect(page.getByRole("dialog").getByRole("checkbox")).toHaveCount(0);
			if (english) {
				const dialog = page.getByRole("dialog", { name: "Local tools" });
				await expect(dialog).toContainText("write and edit files");
				await expect(dialog).toContainText("run terminal commands");
				await expect(dialog).not.toContainText(/\p{Script=Han}/u);
			}
			await page.getByTestId("local-tools-enable").click();
		}
		await connect();
		await expect(trigger).toContainText("已启用");
		await expect(trigger).toHaveAccessibleName("本地工具 · workspace · 已启用");
		await expect(trigger.getByTestId("local-tools-folder")).toHaveText("workspace");
		expect(await trigger.evaluate((button) => button.scrollWidth <= button.clientWidth)).toBe(true);
		await input.fill("用本机工具写入测试文件");
		await Promise.all([expectToolMode(page, "preset"), send.click()]);
		await expect(approval).toContainText("kit-local-demo.txt");
		await expect(approval).toContainText("OpenAgentKit local tools demo");
		await expect(approval).toContainText("写入文件");
		await checkApprovalButtons(approval, ["拒绝", "允许一次", "本轮允许", "会话允许"], "停止本轮");
		expect(existsSync(target)).toBe(false);
		await selectProcessDisplay(page, "compact");
		const summary = page.getByRole("group", { name: "执行过程", exact: true }).last().locator("> summary");
		await expect(summary).toContainText("等待确认");
		// 页面关闭后必须使用新的一次性码。新绑定不认领刷新前的请求。
		const outputsBeforeReload = requests.outputs;
		await page.reload();
		await expect(trigger).toContainText("需重发");
		await expect(summary).toContainText("需重新发送");
		await expect(trigger.getByTestId("local-tools-folder")).toHaveCount(0);
		await expect(approval).toHaveCount(0);
		await connect();
		const paused = page.getByTestId("local-tools-paused");
		await expect(paused).toContainText("本机工作目录或授权已变化，旧请求已暂停。请核对上次结果，停止本轮后重新发起。");
		await expect(approval).toHaveCount(0);
		await expect(trigger).toContainText("已暂停");
		await expect(summary).toContainText("已暂停");
		await selectProcessDisplay(page, "detailed");
		await trigger.click();
		const settings = page.getByRole("dialog", { name: "本地工具" });
		await expect(settings.getByRole("alert")).toContainText("旧请求已暂停");
		await expect(settings.getByRole("button", { name: "重新检查状态" })).toHaveCount(0);
		await settings.getByRole("button", { name: "关闭设置" }).click();
		await paused.getByRole("button", { name: "停止本轮" }).click();
		await expect(paused).toHaveCount(0);
		await expect(send).toBeVisible();
		expect(requests.outputs).toBe(outputsBeforeReload);
		expect(requests.executions).toBe(0);
		expect(existsSync(target)).toBe(false);
		await sendMessage(page, "重新用本机工具写入测试文件");
		await expect(approval).toContainText("kit-local-demo.txt");
		await page.getByTestId("local-tools-deny").click();
		await expect(page.getByText(/本地工具未完成/).first()).toBeVisible();
		expect(existsSync(target)).toBe(false);
		await input.fill("再用本机工具写入测试文件");
		await send.click();
		await page.getByTestId("local-tools-allow").click();
		await expect(page.getByText(/本地工具已返回/).first()).toBeVisible();
		expect(await readFile(target, "utf8")).toBe("OpenAgentKit local tools demo\n");
		await expect(send).toBeVisible();
		await selectPermission(page, "turn");
		await expect(trigger).toHaveAccessibleName("本地工具 · workspace · 已启用");
		await input.fill('kit_local_write {"path":"auto.txt","content":"done"}');
		await send.click();
		await expect.poll(() => existsSync(join(workspace, "auto.txt"))).toBe(true);
		await expect(approval).toHaveCount(0);
		await expect(send).toBeVisible();
		await expect(page.getByTestId("local-permission-trigger")).toHaveAccessibleName("本地工具执行权限 · 每次确认");
		await trigger.click();
		await page.getByRole("button", { name: "断开本机" }).click();
		await expect(trigger).toHaveText("本地工具");

		// Vue 的移动项目不收集本文件，桌面项目也用窄视口检查四个长英文操作的两行布局。
		if (isMobile || info.project.name === "vue-desktop") await page.setViewportSize({ width: 320, height: 640 });
		await page.goto(`/chat/${slug}?lang=en`);
		await connect(true);
		const englishInput = page.getByLabel("Message", { exact: true });
		await englishInput.fill('kit_local_write {"path":"notes.txt","content":"First draft"}');
		await page.getByRole("button", { name: "Send", exact: true }).click();
		await expect(approval).toContainText("Write files");
		await expect(approval).not.toContainText(/\p{Script=Han}/u);
		await checkApprovalButtons(approval, ["Deny", "Allow once", "Allow this turn", "Allow this chat"], "Stop turn");
		await expect(trigger).toContainText("Needs review");
		expect(await trigger.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		await approval.getByText("All arguments").click();
		await expect(approval.getByText("kit_local_write", { exact: true })).toBeVisible();
		await page.getByTestId("local-tools-deny").click();
		await expect(approval).toHaveCount(0);
		expect(existsSync(join(workspace, "notes.txt"))).toBe(false);
		expect(requests.outputs).toBeGreaterThan(0);
		expect(requests.updates).toBe(0);
	} finally {
		await cli.close();
	}
});

async function sendMessage(page: Page, message: string) {
	await page.getByLabel("消息输入", { exact: true }).fill(message);
	await page.getByRole("button", { name: "发送", exact: true }).click();
}

test("本地工具审批：未启用时隐藏权限与位置，启用后可选五种本轮写入位置", async ({ page, request }, info) => {
	const slug = `targets-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const permission = page.getByTestId("local-permission-trigger");
	const cli = await startCli(page, info);
	try {
		const settings = page.getByRole("dialog", { name: "本地工具", exact: true });
		const target = settings.getByTestId("write-target-trigger");
		const trigger = page.getByTestId("local-tools-trigger");
		await expect(trigger).toBeVisible();
		await expect(permission).toHaveCount(0);
		await trigger.click();
		await expect(settings).toBeVisible();
		await expect(target).toHaveCount(0);
		await settings.getByRole("button", { name: "关闭设置" }).click();
		await cli.connect();
		await expect(permission).toHaveCount(0);
		await expect(target).toHaveCount(0);
		await settings.getByTestId("local-tools-enable").click();
		await expect(permission).toBeVisible();
		await trigger.click();
		await expect(settings.getByRole("switch")).toHaveCount(0);
		await expect(target).toHaveText("自动判断");
		await target.click();
		const protection = page.getByRole("dialog", { name: "本轮写入位置", exact: true });
		await expect(protection.getByRole("radio")).toHaveCount(5);
		const save = protection.getByRole("button", { name: "应用到本轮" });
		const choices = { normal: "自动判断", cloud: "仅云端", local: "仅本机", confirm: "写入前确认", none: "只读" };
		await expect(protection.locator('input[value="normal"]')).toBeChecked();
		for (const [mode, label] of Object.entries(choices)) {
			const option = protection.locator(`input[type="radio"][value="${mode}"]`);
			await expect(option).toHaveAccessibleName(new RegExp(`^${label}`));
			await option.check();
			await expect(option).toBeChecked();
			if (mode === "cloud" || mode === "local") {
				const path = protection.getByRole("textbox");
				await expect(path).toHaveValue("");
				await path.fill("../other.md");
				await expect(save).toBeDisabled();
				await path.fill(mode === "cloud" ? "/mnt/session/outputs/example.md" : "example.md");
			} else await expect(protection.getByRole("textbox")).toHaveCount(0);
			await expect(save).toBeEnabled();
		}
		await save.click();
		await expect(target).toHaveText("只读");
		await target.click();
		await expect(protection.locator('input[value="none"]')).toBeChecked();
		await protection.locator('input[value="normal"]').check();
		await protection.getByRole("button", { name: "取消", exact: true }).click();
		await expect(target).toHaveText("只读");
		await settings.getByRole("button", { name: "断开本机" }).click();
		await expect(trigger).toHaveText("本地工具");
		await expect(permission).toHaveCount(0);
	} finally {
		await cli.close();
	}
});

test("本地工具审批：取消提权不执行，本轮允许到期，会话允许跨轮但保留推断写入保护", async ({ page, request }, info) => {
	const slug = `scope-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const cli = await startCli(page, info);
	const requests = observeLocalTools(page);
	const card = page.getByTestId("local-tools-approval");
	const permission = page.getByTestId("local-permission-trigger");
	const send = page.getByRole("button", { name: "发送", exact: true });
	const write = (path: string) => sendMessage(page, `kit_local_write ${JSON.stringify({ path, content: path })}`);
	async function written(path: string, calls: number, content = path) {
		await expect.poll(() => requests.outputs).toBe(calls);
		await expect(send).toBeVisible();
		await expect(card).toHaveCount(0);
		expect(requests.executions).toBe(calls);
		expect(await readFile(join(cli.workspace, path), "utf8")).toBe(content);
	}
	try {
		await cli.connect();
		await page.getByTestId("local-tools-enable").click();
		await write("turn.txt");
		await expect(card).toContainText("turn.txt");
		await card.getByTestId("local-tools-allow-turn").click();
		await confirmPermission(page, "turn", true);
		await expect(card).toContainText("turn.txt");
		await expect(permission).toHaveAccessibleName("本地工具执行权限 · 每次确认");
		expect(requests).toMatchObject({ executions: 0, outputs: 0 });
		expect(existsSync(join(cli.workspace, "turn.txt"))).toBe(false);

		await card.getByTestId("local-tools-allow-turn").click();
		await confirmPermission(page, "turn");
		await written("turn.txt", 1);
		await expect(permission).toHaveAccessibleName("本地工具执行权限 · 每次确认");
		await write("session.txt");
		await expect(card).toContainText("session.txt");
		expect(existsSync(join(cli.workspace, "session.txt"))).toBe(false);
		await card.getByTestId("local-tools-allow-session").click();
		await confirmPermission(page, "session");
		await written("session.txt", 2);
		await expect(permission).toHaveAccessibleName("本地工具执行权限 · 当前会话自动");
		await write("next.txt");
		await written("next.txt", 3);

		// 直接样本不触发自动选端。这里改用业务文本，并核对实际发出的写入范围。
		const [message] = await Promise.all([
			page.waitForRequest(
				(req) => req.method() === "POST" && /\/api\/kit\/sessions\/[^/]+\/messages$/.test(new URL(req.url()).pathname),
			),
			sendMessage(page, "用本机工具写入测试文件"),
		]);
		expect(message.postDataJSON().write_target).toEqual({ location: "local", source: "inferred" });
		await expect(card).toContainText("kit-local-demo.txt");
		await expect(permission).toHaveAccessibleName("本地工具执行权限 · 当前会话自动");
		expect(requests.executions).toBe(3);
		expect(existsSync(join(cli.workspace, "kit-local-demo.txt"))).toBe(false);
		await card.getByTestId("local-tools-allow").click();
		await written("kit-local-demo.txt", 4, "OpenAgentKit local tools demo\n");
		await expect(permission).toHaveAccessibleName("本地工具执行权限 · 当前会话自动");

		await selectPermission(page, "ask");
		await write("manual.txt");
		await expect(card).toContainText("manual.txt");
		await card.getByTestId("local-tools-deny").click();
		await expect.poll(() => requests.outputs).toBe(5);
		await expect(send).toBeVisible();
		expect(requests.executions).toBe(4);
		expect(existsSync(join(cli.workspace, "manual.txt"))).toBe(false);
	} finally {
		await cli.close();
	}
});

test("本地工具审批：旧智能体无法启用本机工具，不改会话且仍可普通聊天", async ({ page, request }, info) => {
	const slug = `legacy-${Date.now().toString(36)}-${info.project.name}`;
	await seedListedAgent(request, slug, slug);
	const requests = observeLocalTools(page);
	await page.goto(`/chat/${slug}`);
	const send = page.getByRole("button", { name: "发送", exact: true });
	const chat = async (text: string) => {
		await sendMessage(page, text);
		await expect(page.getByText(`收到：「${text}」。`, { exact: false }).first()).toBeVisible();
		await expect(send).toBeVisible();
	};
	// 先创建真实会话，跳过首发前只保存本机勾选的草稿状态。
	await chat("你好，请介绍一下自己");
	const session = new URL(page.url()).pathname;
	expect(session).toMatch(/^\/chat\/[^/]+\/[^/]+$/);
	const cli = await startCli(page, info);
	try {
		await cli.connect();
		await Promise.all([expectToolMode(page, "unsupported"), page.getByTestId("local-tools-enable").click()]);
		const dialog = page.getByRole("dialog", { name: "本地工具" });
		await expect(dialog.getByRole("alert")).toContainText("使用新版 Kit 发布的智能体开启新会话");
		await expect(dialog.getByRole("button", { name: "重新检查状态" })).toHaveCount(0);
		await dialog.getByRole("button", { name: "关闭设置" }).click();
		await expect(page.getByTestId("local-tools-trigger")).toContainText("暂不支持");
		await chat("继续普通聊天，讲一个小故事");
		expect(new URL(page.url()).pathname).toBe(session);
		expect(requests.updates).toBe(0);
		expect(requests.outputs).toBe(0);
	} finally {
		await cli.close();
	}
});

test("本地工具审批：预置入口未连接时停止，下一轮可以直接聊天", async ({ page, request }, info) => {
	const slug = `preset-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	await sendMessage(page, "请用本机工具写入测试文件");
	const waiting = page.getByRole("status").filter({ hasText: "文件和终端请求须在发送前授权" });
	await expect(waiting).toBeVisible();
	await page.getByRole("button", { name: "停止本轮", exact: true }).click();
	await expect(page.getByTestId("local-tools-trigger")).toHaveText("本地工具");
	const sent = page.waitForResponse(
		(response) => response.url().endsWith("/messages") && response.request().method() === "POST",
	);
	await sendMessage(page, "普通聊天，介绍下你自己");
	expect((await sent).ok()).toBe(true);
	await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
	await expect(waiting).toHaveCount(0);
});

test("本地工具审批：直接读取须先授权，首发后补连不执行旧请求，重新发送只回填一次", async ({ page, request }, info) => {
	const slug = `first-connect-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const cli = await startCli(page, info);
	const requests = observeLocalTools(page);
	try {
		await writeFile(join(cli.workspace, "README.md"), "first-connection-ok");
		await sendMessage(page, "读本机 README.md");
		await expect(page.getByRole("status").filter({ hasText: "文件和终端请求须在发送前授权" })).toBeVisible();
		await expect(page.getByTestId("local-tools-trigger")).toHaveAccessibleName("本地工具 · 需重发");
		expect(requests.outputs).toBe(0);
		await cli.connect();
		await page.getByTestId("local-tools-enable").click();
		const paused = page.getByTestId("local-tools-paused");
		await expect(paused).toContainText("旧请求已暂停");
		expect(requests.executions).toBe(0);
		expect(requests.outputs).toBe(0);
		await paused.getByRole("button", { name: "停止本轮" }).click();
		await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
		await sendMessage(page, "读本机 README.md");
		await expect(page.getByText(/本地工具已返回.*first-connection-ok/).first()).toBeVisible();
		await expect(page.getByTestId("local-tools-paused")).toHaveCount(0);
		expect(requests.outputs).toBe(1);
		expect(requests.executions).toBe(1);
	} finally {
		await cli.close();
	}
});

test("本地工具审批：换到同名目录后暂停旧读请求，只为新请求读取新目录", async ({ page, request }, info) => {
	const slug = `change-dir-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const requests = observeLocalTools(page);
	let cli = await startCli(page, info, [], "A/project");
	try {
		await writeFile(join(cli.workspace, "README.md"), "only-in-A");
		await cli.connect();
		await page.getByTestId("local-tools-enable").click();
		// 延迟页面看到直接读取的时机，保留服务端原待办和真实 CLI。
		let delayed = false;
		const endpoint = "**/api/kit/sessions/*/local-tools";
		await page.route(endpoint, async (route) => {
			const response = await route.fetch();
			const { data } = await response.json();
			if (!data.pending?.some((call: { name: string }) => call.name === "kit_local_read"))
				return route.fulfill({ response });
			expect(data.turn_event_id).toBeTruthy();
			expect(data.catalogs).toBeUndefined();
			expect(data.pending).toMatchObject([{ name: "kit_local_read", arguments: { path: "README.md" } }]);
			await route.fulfill({ json: { data: { mode: data.mode, pending: [] } } });
			delayed = true;
		});
		await sendMessage(page, "读本机 README.md");
		await expect.poll(() => delayed).toBe(true);
		expect(requests.outputs).toBe(0);
		await page.reload();
		await page.unroute(endpoint);
		await expect(page.getByTestId("local-tools-trigger")).toContainText("需重发");
		await cli.close();
		cli = await startCli(page, info, [], "B/project");
		await writeFile(join(cli.workspace, "README.md"), "only-in-B");
		await cli.connect();
		await page.getByTestId("local-tools-enable").click();
		const paused = page.getByTestId("local-tools-paused");
		await expect(paused).toContainText("旧请求已暂停");
		await paused.getByRole("button", { name: "停止本轮" }).click();
		await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
		expect(requests.outputs).toBe(0);
		expect(requests.executions).toBe(0);
		await sendMessage(page, "再次读本机 README.md");
		await expect(page.getByText(/本地工具已返回.*only-in-B/).first()).toBeVisible();
		expect(requests.outputs).toBe(1);
		expect(requests.executions).toBe(1);
		await expect(page.getByText(/only-in-A/)).toHaveCount(0);
	} finally {
		await cli.close();
	}
});

test("本地工具审批：会话在另一端被停止后移除旧卡，下一轮重新确认", async ({ page, request }, info) => {
	const slug = `stale-approval-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const cli = await startCli(page, info);
	const card = page.getByTestId("local-tools-approval");
	try {
		await cli.connect();
		await page.getByTestId("local-tools-enable").click();
		await sendMessage(page, 'kit_local_write {"path":"old.txt","content":"old"}');
		await expect(card).toContainText("old.txt");
		const sessionId = new URL(page.url()).pathname.split("/").at(-1);
		expect(sessionId).toMatch(/^sess_mock_/);
		// 使用同一成员身份从独立请求中断会话，当前页面只通过 SSE 看到状态变化。
		expect((await request.post(`/api/kit/sessions/${sessionId}/interrupt`)).ok()).toBe(true);
		await expect(card).toHaveCount(0);
		expect(existsSync(join(cli.workspace, "old.txt"))).toBe(false);

		await sendMessage(page, 'kit_local_write {"path":"new.txt","content":"new"}');
		await expect(card).toContainText("new.txt");
		expect(existsSync(join(cli.workspace, "new.txt"))).toBe(false);
		await page.getByTestId("local-tools-allow").click();
		await expect.poll(() => readFile(join(cli.workspace, "new.txt"), "utf8").catch(() => "")).toBe("new");
		expect(existsSync(join(cli.workspace, "old.txt"))).toBe(false);
	} finally {
		await cli.close();
	}
});

test("本地工具审批：另一页停止后取消正在运行的命令且不回填旧结果", async ({ page, request }, info) => {
	const slug = `remote-stop-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const cli = await startCli(page, info);
	const requests = observeLocalTools(page);
	let other: Page | undefined;
	try {
		const started = join(cli.workspace, "started.txt");
		const late = join(cli.workspace, "late.txt");
		await writeFile(
			join(cli.workspace, "wait.cjs"),
			'const fs = require("node:fs");\nfs.writeFileSync("started.txt", String(process.pid));\nsetTimeout(() => fs.writeFileSync("late.txt", "finished"), 30000);\n',
		);
		await cli.connect();
		await page.getByTestId("local-tools-enable").click();
		await sendMessage(page, 'kit_local_shell {"command":"node wait.cjs"}');
		await expect(page.getByTestId("local-tools-approval")).toContainText("node wait.cjs");
		expect(existsSync(started)).toBe(false);
		await page.getByTestId("local-tools-allow").click();
		await expect.poll(() => readFile(started, "utf8").catch(() => "")).toMatch(/^[1-9]\d*$/);
		const pid = Number(await readFile(started, "utf8"));
		const popup = page.waitForEvent("popup");
		await page.evaluate(() => {
			window.open(location.href);
		});
		other = await popup;
		const canceled = page.waitForResponse(
			(response) =>
				new URL(response.url()).hostname === "127.0.0.1" &&
				response.url().endsWith("/rpc") &&
				response.request().method() === "POST" &&
				response.request().postDataJSON()?.op === "cancel",
		);
		const sentBeforeStop = requests.outputs;
		await other.getByRole("button", { name: "停止本轮", exact: true }).click();
		expect((await canceled).ok()).toBe(true);
		await expect
			.poll(() => {
				try {
					process.kill(pid, 0);
					return true;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
					throw error;
				}
			})
			.toBe(false);
		expect(existsSync(late)).toBe(false);
		await expect(page.getByTestId("local-tools-trigger")).toContainText("已启用");
		expect(requests.outputs).toBe(sentBeforeStop);

		await sendMessage(page, 'kit_local_write {"path":"next.txt","content":"next"}');
		await expect(page.getByTestId("local-tools-approval")).toContainText("next.txt");
		await page.getByTestId("local-tools-allow").click();
		await expect.poll(() => readFile(join(cli.workspace, "next.txt"), "utf8").catch(() => "")).toBe("next");
		await expect.poll(() => requests.outputs).toBe(sentBeforeStop + 1);
	} finally {
		await other?.close();
		await cli.close();
	}
});

test("本地工具审批：执行中停止失败时提示结果未知，不自动重试或回填", async ({ page, request }, info) => {
	const slug = `stop-unknown-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	await selectProcessDisplay(page, "compact");
	const cli = await startCli(page, info);
	const counts = observeLocalTools(page);
	try {
		await writeFile(
			join(cli.workspace, "wait.cjs"),
			'require("node:fs").writeFileSync("started.txt","ready");setTimeout(()=>{},30000);',
		);
		await cli.connect();
		await page.getByTestId("local-tools-enable").click();
		await sendMessage(page, 'kit_local_shell {"command":"node wait.cjs"}');
		await page.getByTestId("local-tools-allow").click();
		await expect.poll(() => existsSync(join(cli.workspace, "started.txt"))).toBe(true);
		const run = page.getByRole("group", { name: "执行过程", exact: true }).last();
		const summary = run.locator("> summary");
		await expect(summary).toContainText("正在执行命令");
		await page.route("**/api/kit/sessions/*/interrupt", (route) =>
			route.fulfill({ status: 503, json: { error: { code: "internal", message: "mock interrupt failure" } } }),
		);
		await page.getByRole("button", { name: "停止", exact: true }).click();
		await expect(summary).toContainText("执行结果未知，请核对");
		await summary.click();
		await expect(run.locator("details > summary").last()).toContainText("执行结果未知，请核对");
		await expect(run).not.toContainText("已暂停");
		expect(counts.executions).toBe(1);
		expect(counts.outputs).toBe(0);
	} finally {
		await cli.close();
	}
});

test("本地工具审批：停止请求失败后仍可拒绝，核验失败时同步撤销会话自动权限", async ({ page, request }, info) => {
	const slug = `recover-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.name));
	const cli = await startCli(page, info);
	const trigger = page.getByTestId("local-tools-trigger");
	const card = page.getByTestId("local-tools-approval");
	const target = join(cli.workspace, "kit-local-demo.txt");
	const send = page.getByRole("button", { name: "发送", exact: true });
	try {
		await cli.connect();
		const settings = page.getByRole("dialog", { name: "本地工具" });
		const close = settings.getByRole("button", { name: "关闭设置" });
		await expect(close).toHaveText("");
		await expect(close.locator("svg")).toBeVisible();
		const toolLayout = await settings.evaluate((dialog) => {
			const hint = dialog.querySelector('[data-testid="local-tools-included"]');
			const enable = dialog.querySelector('[data-testid="local-tools-enable"]');
			const disconnect = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "断开本机");
			if (!hint || !enable || !disconnect) return false;
			const sameRow = (a: Element, b: Element) =>
				Math.abs(a.getBoundingClientRect().top - b.getBoundingClientRect().top) < 5;
			return (
				hint.scrollWidth <= hint.clientWidth + 1 &&
				hint.scrollHeight <= hint.clientHeight + 1 &&
				enable.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom &&
				dialog.scrollWidth <= dialog.clientWidth + 1 &&
				sameRow(enable, disconnect) &&
				disconnect.getBoundingClientRect().right <= dialog.getBoundingClientRect().right
			);
		});
		expect(toolLayout).toBe(true);
		await settings.getByTestId("local-tools-policy").scrollIntoViewIfNeeded();
		await expect(close).toBeInViewport();
		await expect(settings.getByTestId("local-tools-enable")).toBeInViewport();
		await page.getByTestId("local-tools-enable").click();
		await sendMessage(page, "用本机工具写入测试文件");
		await expect(card).toContainText("kit-local-demo.txt");
		let interrupts = 0;
		await page.route("**/api/kit/sessions/*/interrupt", (route) => {
			if (route.request().method() !== "POST") return route.continue();
			interrupts++;
			return route.fulfill({ status: 503, json: { error: { code: "internal", message: "mock interrupt failure" } } });
		});
		await card.getByRole("button", { name: "停止本轮" }).click();
		await expect(page.getByText(/无法确认本轮是否已停止/).first()).toBeVisible();
		await expect(card).toContainText("kit-local-demo.txt");
		await page.getByTestId("local-tools-deny").click();
		await expect(page.getByText(/本地工具未完成/).first()).toBeVisible();
		await expect(send).toBeVisible();
		expect(interrupts).toBe(1);
		expect(existsSync(target)).toBe(false);

		const permission = page.getByTestId("local-permission-trigger");
		const policy = page.getByTestId("local-tools-policy");
		await expect(permission).toHaveAccessibleName("本地工具执行权限 · 每次确认");
		await selectPermission(page, "session");
		await trigger.click();
		await expect(policy).toContainText(/自动.*断开/);
		await expect(settings).toContainText("恢复每次确认");
		await page.route(
			"**/api/kit/sessions/*/local-tools",
			(route) => route.fulfill({ status: 503, json: { error: { code: "internal", message: "mock poll failure" } } }),
			{ times: 1 },
		);
		const retry = page.getByRole("button", { name: "重新检查状态" });
		await expect(retry).toBeVisible();
		await expect(permission).toHaveAttribute("aria-label", "本地工具执行权限 · 每次确认");
		await expect(policy).toContainText(/写入.*确认/);
		await retry.click();
		await expect(retry).toHaveCount(0);
		await expect(policy).toContainText(/写入.*确认/);
		await page.getByRole("button", { name: "关闭设置" }).click();
		await expect(trigger).toContainText("已启用");
		await expect(permission).toHaveAccessibleName("本地工具执行权限 · 每次确认");
		await sendMessage(page, "再用本机工具写入测试文件");
		await expect(card).toContainText("kit-local-demo.txt");
		await page.getByTestId("local-tools-deny").click();
		await expect(send).toBeVisible();
		expect(existsSync(target)).toBe(false);
		expect(errors).toEqual([]);
	} finally {
		await cli.close();
	}
});

test("本地工具审批：文件直调，同名 Skill 和 MCP 仅通过本轮扩展清单调用", async ({ page, request }, info) => {
	const slug = `catalog-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	for (const base of ["home", "workspace"]) {
		const skill = info.outputPath(base, ".agents", "skills", "demo");
		await mkdir(skill, { recursive: true });
		await writeFile(join(skill, "SKILL.md"), `---\nname: demo\ndescription: Shared notes\n---\n${base}`);
	}
	const fileName = "report1.md";
	const contents = "Version 1, total 123.";
	await writeFile(info.outputPath("workspace", fileName), contents);
	const script = info.outputPath("mcp.mjs");
	await writeFile(
		script,
		`import {createInterface} from "node:readline";
for await (const line of createInterface({input: process.stdin})) {
  const {method, id} = JSON.parse(line);
  if (id == null) continue;
  const result = method === "initialize"
    ? { protocolVersion: "2025-06-18", capabilities: {tools:{}}, serverInfo: {name:"demo", version:"1.0"} }
    : method === "tools/call" ? { content:[{ type:"text", text:"mcp-sample-ok" }] }
    : { tools: [{name:"sample", inputSchema:{type:"object"}}] };
  console.log(JSON.stringify({id, jsonrpc:"2.0", result}));
}`,
	);
	const config = info.outputPath("mcp.json");
	await writeFile(
		config,
		JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: [script], env: { NO_COLOR: "1" } } } }),
	);
	const cli = await startCli(page, info, ["--mcp-config", config]);
	const outputs: string[] = [];
	page.on("request", (req) => {
		if (req.method() === "POST" && req.url().endsWith("/local-tools/outputs")) outputs.push(req.postDataJSON().output);
	});
	try {
		// 仅使用本机发现结果里的合成工具名。先验明直接文件操作不会顺带回填该清单。
		const list = page.waitForResponse(
			(response) =>
				response.url().endsWith("/rpc") &&
				response.request().method() === "POST" &&
				response.request().postDataJSON()?.op === "list",
		);
		await cli.connect();
		const { data } = await (await list).json();
		const discovered: { source?: string; kind: string; functionNames: string[] }[] = data.tools;
		const project = discovered.find((tool) => tool.source === "project")?.functionNames[0];
		const mcp = discovered.find((tool) => tool.kind === "mcp")?.functionNames[0];
		expect(project).toMatch(/^kit_local_skill_read_/);
		expect(mcp).toMatch(/^kit_local_mcp_/);
		await expect(page.locator('input[data-tool-id="mcp:demo:sample"]')).not.toBeChecked();
		const skills = page.locator('input[data-tool-id^="skill:"]');
		await expect(skills).toHaveCount(2);
		await expect(page.getByRole("dialog").getByRole("checkbox", { checked: true })).toHaveCount(0);
		for (const skill of await skills.all()) await skill.check();
		await page.getByTestId("local-tools-enable").click();
		await sendMessage(page, "请用本机工具列出当前目录");
		await expect(page.getByText(/本地工具已返回/).first()).toBeVisible();
		expect(outputs).toHaveLength(1);
		expect(outputs[0]).toContain(fileName);
		await sendMessage(page, `kit_local_read ${JSON.stringify({ path: fileName })}`);
		await expect(page.getByText(/本地工具已返回.*Version 1, total 123\./).first()).toBeVisible();
		expect(outputs).toHaveLength(2);
		expect(outputs.at(-1)).toContain(contents);
		await sendMessage(page, `${project} {}`);
		await expect.poll(() => outputs.length).toBe(4);
		const catalog = outputs[2]!;
		const names = JSON.parse(catalog).tools.map((tool: { name: string }) => tool.name);
		expect(names).toEqual([
			expect.stringMatching(/^kit_local_skill_read_/),
			expect.stringMatching(/^kit_local_skill_read_/),
		]);
		expect(new Set(names).size).toBe(2);
		expect(names).toContain(project);
		expect(catalog).toContain("demo（用户.agents）");
		expect(catalog).toContain("demo（项目.agents）");
		expect(catalog).not.toContain(info.outputDir);
		expect(outputs[3]).toContain("workspace");
		await expect(
			page.locator("summary:has([data-tool-source=local])").filter({ hasText: "读取 Skill" }).last(),
		).toContainText("demo（项目.agents）");
		await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
		await page.getByTestId("local-tools-trigger").click();
		await page.locator('input[data-tool-id="mcp:demo:sample"]').check();
		await page.getByTestId("local-tools-enable").click();
		await sendMessage(page, `${mcp} {}`);
		await expect(page.getByTestId("local-tools-approval")).toContainText("sample");
		expect(outputs).toHaveLength(5);
		expect(
			JSON.parse(outputs[4]!)
				.tools.map((tool: { name: string }) => tool.name)
				.sort(),
		).toEqual([...names, mcp].sort());
		await page.getByTestId("local-tools-allow").click();
		await expect(page.getByText(/本地工具已返回.*mcp-sample-ok/).first()).toBeVisible();
		expect(outputs).toHaveLength(6);
		expect(outputs[5]).toContain("mcp-sample-ok");
		await expect(
			page.locator("summary:has([data-tool-source=local])").filter({ hasText: "调用 MCP" }).last(),
		).toContainText("demo / sample");
	} finally {
		await cli.close();
	}
});

test("英文云端工具审批卡片的两个决策按钮等宽等高", async ({ page, request, isMobile }, info) => {
	if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
	const slug = `cloud-${Date.now().toString(36)}-${info.project.name}`;
	await seedListedAgent(request, slug, slug);
	await page.goto(`/chat/${slug}?lang=en`);
	await page.getByLabel("Message", { exact: true }).fill("approval artifact");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	const card = page.getByRole("region", { name: "Tool approval read_file", exact: true });
	await checkApprovalButtons(card, ["Deny", "Allow"]);
	await page.route("**/api/kit/sessions/*/tool-approvals", (route) =>
		route.request().method() === "POST"
			? route.fulfill({ status: 409, json: { error: { code: "conflict", message: "审批已过期" } } })
			: route.continue(),
	);
	await card.getByRole("button", { name: "Deny" }).click();
	await expect(card.getByRole("alert")).toContainText("Approval submission failed");
	await expect(card.getByRole("button", { name: "Allow" })).toHaveCount(0);
	await card.getByRole("button", { name: "Refresh status" }).click();
	await expect(card.getByRole("alert")).toHaveCount(0);
	await checkApprovalButtons(card, ["Deny", "Allow"]);
});

test("本地工具审批：本机和云端的同名文件在收起、展开及刷新后可区分", async ({ page, request }, info) => {
	const slug = `source-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const cli = await startCli(page, info);
	try {
		await writeFile(join(cli.workspace, "README.md"), "LOCAL-README");
		await cli.connect();
		await page.getByTestId("local-tools-enable").click();
		for (const source of ["云端", "本机"]) {
			await sendMessage(page, `读取${source} README.md`);
			await expect(page.locator("[data-source-summary]").filter({ hasText: source })).toBeVisible();
			await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
		}
		await page.reload();
		for (const [place, tag, output] of [
			["本机", "local", "LOCAL-README"],
			["云端", "cloud", "CLOUD-README"],
		] as const) {
			const header = page.locator("[data-source-summary]").filter({ hasText: place });
			await expect(header).toBeVisible();
			await header.click();
			const row = page.locator(`summary:has([data-tool-source="${tag}"])`);
			await expect(row).toBeVisible();
			await expect(row).toContainText(place);
			await expect(row).toContainText("读取文件");
			await expect(row).toContainText("README.md");
			await row.click();
			await expect(row.locator("..")).toContainText(output);
		}
	} finally {
		await cli.close();
	}
});
