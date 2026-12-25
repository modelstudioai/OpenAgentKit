import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { seedListedAgent, seedPresetAgent } from "./helpers.ts";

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

async function checkApprovalButtons(card: Locator, labels: string[]) {
	const buttons = card.getByRole("button");
	await expect(buttons).toHaveText(labels);
	const sizes = await buttons.evaluateAll((items) =>
		items.map((item) => {
			const rect = item.getBoundingClientRect();
			return {
				width: rect.width,
				height: rect.height,
				top: rect.top,
				font: getComputedStyle(item).fontSize,
				fits:
					item.scrollWidth <= item.clientWidth &&
					item.scrollHeight <= item.clientHeight &&
					rect.right <= innerWidth &&
					rect.left >= 0,
			};
		}),
	);
	for (const size of sizes) {
		expect(size.fits).toBe(true);
		expect(size.font).toBe(sizes[0]?.font);
		for (const key of ["width", "height", "top"] as const) expect(Math.abs(size[key] - sizes[0]![key])).toBeLessThan(1);
	}
}

async function startCli(page: Page, info: TestInfo, args: string[] = []) {
	const workspace = info.outputPath("workspace");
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
			await expect(page.locator('input[data-tool-id="write"]')).toBeVisible();
		},
		async close() {
			if (cli.exitCode === null && cli.kill()) await once(cli, "exit");
		},
	};
}

// 只观察浏览器发给 Kit 的请求，不记录本机连接码、令牌或工具正文。
function observeLocalTools(page: Page) {
	const counts = { updates: 0, outputs: 0 };
	page.on("request", (req) => {
		const path = new URL(req.url()).pathname;
		if (path.endsWith("/local-tools") && req.method() === "PUT") counts.updates++;
		if (path.endsWith("/local-tools/outputs") && req.method() === "POST") counts.outputs++;
	});
	return counts;
}

async function expectToolMode(page: Page, mode: "preset" | "unsupported") {
	const response = await page.waitForResponse(
		(res) => res.request().method() === "GET" && new URL(res.url()).pathname.endsWith("/local-tools"),
	);
	expect(response.status()).toBe(200);
	expect((await response.json()).data).toEqual({ mode, pending: expect.any(Array) });
}

test("本地工具审批：CLI 首发绑定、刷新恢复、允许和拒绝、全自动与断开", async ({ page, request, isMobile }, info) => {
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
		async function connect(mode: "initial" | "recover" | "english" = "initial") {
			await cli.connect();
			const write = page.locator('input[data-tool-id="write"]');
			await expect(write).toBeVisible();
			await expect(write).not.toBeChecked();
			if (mode === "recover") {
				// 重新授权时允许缩小清单，无需重建之前的文件读取权限。
				await page.locator('input[data-tool-id="read"]').uncheck();
			}
			if (mode === "english") {
				const dialog = page.getByRole("dialog", { name: "Local tools" });
				await expect(dialog).toContainText("Write files");
				await expect(dialog).toContainText("Run commands");
				await expect(dialog).not.toContainText(/\p{Script=Han}/u);
			}
			await write.check();
			await page.getByTestId("local-tools-enable").click();
		}
		await connect();
		await expect(trigger).toContainText("已启用");
		await input.fill("用本机工具写入测试文件");
		await Promise.all([expectToolMode(page, "preset"), send.click()]);
		await expect(approval).toContainText("kit-local-demo.txt");
		await expect(approval).toContainText("OpenAgentKit local tools demo");
		await expect(approval).toContainText("写入文件");
		await checkApprovalButtons(approval, ["停止本轮", "拒绝", "允许一次"]);
		expect(existsSync(target)).toBe(false);
		// 页面关闭后必须使用新的一次性码。历史卡片不能触发执行，恢复原待办仍需用户决定。
		await page.reload();
		await expect(trigger).toContainText("待重连");
		await expect(approval).toHaveCount(0);
		await connect("recover");
		await expect(approval).toContainText("kit-local-demo.txt");
		expect(existsSync(target)).toBe(false);
		await page.getByTestId("local-tools-deny").click();
		await expect(page.getByText(/本地工具未完成/).first()).toBeVisible();
		expect(existsSync(target)).toBe(false);
		await input.fill("再用本机工具写入测试文件");
		await send.click();
		await page.getByTestId("local-tools-allow").click();
		await expect(page.getByText(/本地工具已返回/).first()).toBeVisible();
		expect(await readFile(target, "utf8")).toBe("OpenAgentKit local tools demo\n");
		await expect(send).toBeVisible();
		await trigger.click();
		await page.getByRole("switch", { name: "全自动" }).click();
		await page.getByTestId("local-tools-enable").click();
		await page.getByRole("button", { name: "确认启用全自动" }).click();
		await expect(trigger).toContainText("全自动");
		await input.fill('kit_local_write {"path":"auto.txt","content":"done"}');
		await send.click();
		await expect.poll(() => existsSync(join(workspace, "auto.txt"))).toBe(true);
		await expect(approval).toHaveCount(0);
		await expect(send).toBeVisible();
		await trigger.click();
		await page.getByRole("button", { name: "断开本机" }).click();
		await expect(trigger).toHaveText("本地工具");

		if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
		await page.goto(`/chat/${slug}?lang=en`);
		await connect("english");
		const englishInput = page.getByLabel("Message", { exact: true });
		await englishInput.fill('kit_local_write {"path":"notes.txt","content":"First draft"}');
		await page.getByRole("button", { name: "Send", exact: true }).click();
		await expect(approval).toContainText("Write files");
		await expect(approval).not.toContainText(/\p{Script=Han}/u);
		await checkApprovalButtons(approval, ["Stop turn", "Deny", "Allow once"]);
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
		await expect(dialog.getByRole("alert")).toContainText("新版 Kit 发布的智能体");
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
	const waiting = page.getByRole("status").filter({ hasText: "智能体正在等待本地工具授权" });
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

test("本地工具审批：会话在另一端被停止后移除旧卡，下一轮重新确认", async ({ page, request }, info) => {
	const slug = `stale-approval-${Date.now().toString(36)}-${info.project.name}`;
	await seedPresetAgent(request, slug);
	await page.goto(`/chat/${slug}`);
	const cli = await startCli(page, info);
	const card = page.getByTestId("local-tools-approval");
	try {
		await cli.connect();
		await page.locator('input[data-tool-id="write"]').check();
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
		await page.locator('input[data-tool-id="shell"]').check();
		await page.locator('input[data-tool-id="write"]').check();
		await page.getByTestId("local-tools-enable").click();
		await sendMessage(page, 'kit_local_shell {"command":"node wait.cjs"}');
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
		await expect.poll(() => requests.outputs).toBe(sentBeforeStop + 2);
	} finally {
		await other?.close();
		await cli.close();
	}
});

test("本地工具审批：停止请求失败后仍可拒绝，核验失败时同步撤销全自动", async ({ page, request }, info) => {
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
			const row = dialog.querySelector('[data-tool-id="read"]')?.closest("label");
			const label = row?.querySelector<HTMLElement>('[title="读取文件"]');
			const hint = row?.querySelector<HTMLElement>('[title^="按工作区相对路径读取文本"]');
			const enable = dialog.querySelector('[data-testid="local-tools-enable"]');
			const disconnect = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "断开本机");
			if (!label || !hint || !enable || !disconnect) return false;
			const sameRow = (a: Element, b: Element) =>
				Math.abs(a.getBoundingClientRect().top - b.getBoundingClientRect().top) < 5;
			return (
				(matchMedia("(min-width: 40rem)").matches
					? sameRow(label, hint)
					: hint.getBoundingClientRect().top >= label.getBoundingClientRect().bottom - 1) &&
				hint.scrollWidth <= hint.clientWidth + 1 &&
				hint.scrollHeight <= hint.clientHeight + 1 &&
				enable.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom &&
				dialog.scrollWidth <= dialog.clientWidth + 1 &&
				sameRow(enable, disconnect) &&
				disconnect.getBoundingClientRect().right <= dialog.getBoundingClientRect().right
			);
		});
		expect(toolLayout).toBe(true);
		await settings.getByRole("switch").scrollIntoViewIfNeeded();
		await expect(close).toBeInViewport();
		await expect(settings.getByTestId("local-tools-enable")).toBeInViewport();
		await page.locator('input[data-tool-id="write"]').check();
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

		const automatic = page.getByRole("switch", { name: "全自动" });
		const writeRow = page.locator('label:has(input[data-tool-id="write"])');
		await trigger.click();
		await expect(writeRow).toContainText("逐次确认");
		await automatic.click();
		await expect(writeRow).toContainText("全自动");
		await expect(page.locator('label:has(input[data-tool-id="edit"])')).not.toContainText("全自动");
		await page.getByTestId("local-tools-enable").click();
		await page.getByRole("button", { name: "确认启用全自动" }).click();
		await expect(trigger).toContainText("全自动");
		await trigger.click();
		await expect(automatic).toBeChecked();
		await expect(writeRow).toContainText("全自动");
		await page.route(
			"**/api/kit/sessions/*/local-tools",
			(route) => route.fulfill({ status: 503, json: { error: { code: "internal", message: "mock poll failure" } } }),
			{ times: 1 },
		);
		const retry = page.getByRole("button", { name: "重新检查状态" });
		await expect(retry).toBeVisible();
		await expect(automatic).not.toBeChecked();
		await expect(automatic).toBeDisabled();
		await expect(writeRow).toContainText("逐次确认");
		await retry.click();
		await expect(automatic).toBeEnabled();
		await expect(automatic).not.toBeChecked();
		await expect(writeRow).toContainText("逐次确认");
		await page.getByRole("button", { name: "关闭设置" }).click();
		await expect(trigger).toContainText("已启用");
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

test("本地工具审批：同名 Skill 声明区分来源，MCP 普通开关不改变文件名或正文", async ({ page, request }, info) => {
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
		await cli.connect();
		await expect(page.locator('input[data-tool-id="mcp:demo:sample"]')).not.toBeChecked();
		const skills = page.locator('input[data-tool-id^="skill:"]');
		await expect(skills).toHaveCount(2);
		for (const skill of await skills.all()) await skill.check();
		await page.getByTestId("local-tools-enable").click();
		await sendMessage(page, "请用本机工具列出当前目录");
		await expect(page.getByText(/本地工具已返回/).first()).toBeVisible();
		const [catalog, listing] = outputs;
		expect(catalog).toContain("demo（用户.agents）");
		expect(catalog).toContain("demo（项目.agents）");
		expect(catalog).not.toContain("kit_local_mcp");
		expect(catalog).not.toContain(info.outputDir);
		expect(listing).toContain(fileName);
		await sendMessage(page, `kit_local_read ${JSON.stringify({ path: fileName })}`);
		await expect(page.getByText(/本地工具已返回.*Version 1, total 123\./).first()).toBeVisible();
		expect(outputs.at(-1)).toContain(contents);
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
