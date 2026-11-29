import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startDemo } from "../demo/server.mjs";
import { createNodeClient } from "../dist/node.js";

const databaseUrl = process.env.COLLAB_TEST_DATABASE_URL;
const executablePath = process.env.COLLAB_TEST_CHROME;
const nativeWebMcp = process.env.COLLAB_TEST_WEBMCP === "1";

async function eventually(check, label, timeout = 10_000) {
	const deadline = Date.now() + timeout;
	do {
		if (await check()) return;
		await delay(100);
	} while (Date.now() < deadline);
	throw new Error(`Timed out: ${label}`);
}

async function pair(page, code) {
	await page.locator("#code").fill(code);
	await page.getByRole("button", { name: "配对", exact: true }).click();
	await page.waitForFunction(() => document.querySelector("#status").textContent === "connected");
}

async function send(page, message) {
	await page.locator("#message").fill(message);
	await page.getByRole("button", { name: "发送", exact: true }).click();
}

async function approve(page, tool) {
	const button = page.getByRole("button", { name: `批准 ${tool}`, exact: true });
	await button.click({ timeout: 10_000 });
}

async function waitForMessages(page, pattern, count = 1) {
	await eventually(
		async () => ((await page.locator("#messages").textContent()).match(pattern)?.length ?? 0) === count,
		pattern,
	);
}

test("独立 Demo：浏览器与 Node.js 工具、配对隔离、同一会话续聊及重连", {
	skip: !databaseUrl || !executablePath,
	timeout: 90_000,
}, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "collaboration-sdk-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const demo = await startDemo({ databaseUrl });
	t.after(() => demo.stop());
	const browser = await chromium.launch({
		executablePath,
		args: nativeWebMcp
			? ["--enable-features=WebMCP,WebMCPTesting", "--enable-blink-features=WebMCP,WebMCPTesting"]
			: [],
	});
	t.after(() => browser.close());
	const chat = await browser.newPage();
	const tools = await browser.newPage();
	const peer = await browser.newPage();
	const errors = [];
	for (const page of [chat, tools, peer]) page.on("pageerror", (error) => errors.push(error.message));
	if (!nativeWebMcp) {
		await tools.addInitScript(() => Object.defineProperty(document, "modelContext", { value: undefined }));
	}
	await Promise.all([chat.goto(demo.uiUrl), tools.goto(`${demo.uiUrl}/?role=tools`), peer.goto(demo.uiUrl)]);
	const chatCode = await demo.makeCode(["chat"]);
	await pair(chat, chatCode);
	await pair(peer, await demo.makeCode(["chat"]));
	await tools.locator("#webmcp").check();
	await tools.locator("#tool-status").waitFor({ state: "visible" });
	await pair(tools, await demo.makeCode(["tools"]));

	const launchWorker = (code) => {
		const child = spawn(process.execPath, [fileURLToPath(new URL("../demo/node-worker.mjs", import.meta.url))], {
			env: {
				...process.env,
				COLLAB_CENTER_URL: demo.centerUrl,
				COLLAB_PAIR_CODE: code ?? "",
				COLLAB_DEVICE_DIR: directory,
			},
			stdio: ["ignore", "pipe", "pipe"],
		});
		let output = "";
		for (const stream of [child.stdout, child.stderr])
			stream.on("data", (chunk) => {
				output += chunk;
			});
		const stop = async () => {
			if (child.exitCode !== null || child.signalCode !== null) return;
			const exited = once(child, "exit");
			child.kill("SIGTERM");
			await Promise.race([exited, delay(3_000, null, { ref: false }).then(() => child.kill("SIGKILL"))]);
			await exited;
		};
		t.after(stop);
		return {
			ready: () =>
				eventually(() => {
					if (child.exitCode !== null) throw new Error(output);
					return output.includes("node: connected");
				}, "Node.js 工具在线"),
			stop,
		};
	};

	let worker = launchWorker(await demo.makeCode(["tools"]));
	await worker.ready();
	if (nativeWebMcp) {
		assert.match(await tools.locator("#tool-status").textContent(), /registered$/);
		const result = await tools.evaluate(async () => {
			const context = document.modelContext;
			const tool = (await context.getTools()).find(({ name }) => name === "read_page_filter");
			return context.executeTool(tool, {});
		});
		assert.deepEqual(JSON.parse(result), { period: "2026-11" });
	} else {
		assert.match(await tools.locator("#tool-status").textContent(), /unavailable$/);
	}

	await chat.getByRole("button", { name: "新建会话", exact: true }).click();
	await chat.waitForFunction(() => Boolean(document.querySelector("#session-id").value));
	const sessionId = await chat.locator("#session-id").inputValue();
	await peer.locator("#session-id").fill(sessionId);
	await peer.getByRole("button", { name: "打开会话", exact: true }).click();
	const outsider = createNodeClient({ baseUrl: demo.centerUrl });
	await outsider.pair(await demo.otherGroupCode(["chat"]), "另一个设备组");
	await assert.rejects(outsider.getSession(sessionId), { code: "session_not_found" });
	await assert.rejects(createNodeClient({ baseUrl: demo.centerUrl }).pair(chatCode, "重复配对"), {
		code: "invite_invalid_or_expired",
	});

	await send(chat, "执行对账");
	await approve(chat, "read_page_filter");
	await approve(chat, "read_local_reconciliation");
	await waitForMessages(chat, /2026-11。1 笔付款未匹配回单。/g);
	await waitForMessages(peer, /2026-11。1 笔付款未匹配回单。/g);

	await tools.getByRole("button", { name: "断开连接", exact: true }).click();
	await worker.stop();
	await eventually(async () => {
		const devices = (await demo.deviceList()).filter((device) => ["财务电脑", "财务网页"].includes(device.label));
		return devices.length === 2 && devices.every((device) => !device.online);
	}, "两类工具端离线");
	await send(chat, "帮我列出跟进待办");
	await waitForMessages(peer, /根据本会话记录，可以先补齐缺失回单/g);

	await tools.getByRole("button", { name: "恢复连接", exact: true }).click();
	await tools.waitForFunction(() => document.querySelector("#status").textContent === "connected");
	worker = launchWorker();
	await worker.ready();
	await tools.locator("#period").selectOption("2026-10");
	await chat.reload();
	await chat.waitForFunction(() => document.querySelector("#status").textContent === "connected");
	assert.equal(await chat.locator("#session-id").inputValue(), sessionId);
	await waitForMessages(chat, /2026-11。1 笔付款未匹配回单。/g);
	await send(chat, "执行对账");
	await approve(chat, "read_page_filter");
	await approve(chat, "read_local_reconciliation");
	await waitForMessages(chat, /2026-10。0 笔付款未匹配回单。/g);
	await waitForMessages(peer, /2026-10。0 笔付款未匹配回单。/g);
	assert.equal(await chat.locator("#session-id").inputValue(), sessionId);
	assert.ok((await chat.locator("#messages").textContent()).includes("补齐缺失回单"));
	assert.deepEqual(errors, []);
	assert.match(sessionId, /^[a-f\d-]{36}$/);
});
