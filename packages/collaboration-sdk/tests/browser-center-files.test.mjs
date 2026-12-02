import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { startDemo } from "../demo/server.mjs";

const databaseUrl = process.env.COLLAB_TEST_DATABASE_URL;
const executablePath = process.env.COLLAB_TEST_CHROME;

async function pair(demo, page, scope) {
	await page.locator("#code").fill(await demo.makeCode([scope]));
	await page.getByRole("button", { name: "配对", exact: true }).click();
	await page.waitForFunction(() => document.querySelector("#status").textContent === "connected");
}

async function fileDevice(browser, demo, sessionId, project) {
	const page = await browser.newPage();
	await page.addInitScript((name) => {
		window.showDirectoryPicker = async () =>
			(await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
	}, project);
	await page.goto(`${demo.uiUrl}/?role=tools`);
	await pair(demo, page, "tools");
	await page.evaluate(async (value) => {
		const handle = await (await window.showDirectoryPicker()).getFileHandle("same.md", { create: true });
		const writable = await handle.createWritable();
		await writable.write(value);
		await writable.close();
	}, project);
	await page.locator("#workspace-session").fill(sessionId);
	await page.locator("#allow-write").check();
	await page.locator("#choose-directory").click();
	await page.waitForFunction(() => document.querySelector("#workspace-status").textContent.includes("local_edit"));
	const deviceId = await page.evaluate(() => {
		const key = Object.keys(sessionStorage).find((key) => key.endsWith(":tools"));
		return JSON.parse(sessionStorage.getItem(key)).deviceId;
	});
	return { page, deviceId };
}

test("两个 Browser 设备通过真实协同中心路由，聊天批准仅修改目标设备文件", {
	skip: !databaseUrl || !executablePath,
	timeout: 60000,
}, async (t) => {
	let token;
	const remote = { id: `sesn_${randomUUID()}`, status: "idle", revision: "1" };
	const agents = {
		async create(mcpToken) {
			token = mcpToken;
			return remote;
		},
		async get() {
			return remote;
		},
		async items() {
			return { data: [], next_page: null };
		},
		async send() {},
		async *watch(_id, signal, ready) {
			await ready();
			yield { type: "session.updated" };
			if (!signal.aborted) await once(signal, "abort");
		},
	};
	const demo = await startDemo({ databaseUrl, agents });
	const browser = await chromium.launch({ executablePath });
	t.after(async () => {
		await browser.close();
		await demo.stop();
	});
	const chat = await browser.newPage();
	await chat.goto(demo.uiUrl);
	await pair(demo, chat, "chat");
	await chat.locator("#new-session").click();
	await chat.waitForFunction(() => Boolean(document.querySelector("#session-id").value));
	const sessionId = await chat.locator("#session-id").inputValue();
	const [left, right] = await Promise.all(
		["左侧项目", "右侧项目"].map((project) => fileDevice(browser, demo, sessionId, project)),
	);
	await chat.locator("#message").fill("读取项目");
	await chat.getByRole("button", { name: "发送", exact: true }).click();
	async function mcp(name, args) {
		const response = await fetch(`${demo.centerUrl}/v1/mcp`, {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-Collab-Session": token },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: randomUUID(),
				method: "tools/call",
				params: { name, arguments: args },
			}),
		});
		assert.equal(response.status, 200);
		const { result } = await response.json();
		assert.ok(result?.content[0]);
		return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
	}
	await chat.waitForFunction(() => document.querySelector("#error").textContent === "");
	for (let attempt = 0; !token && attempt < 100; attempt++) await new Promise((resolve) => setTimeout(resolve, 30));
	assert.ok(token);
	const directory = await mcp("list_device_tools", {});
	for (const { deviceId } of [left, right]) {
		assert.deepEqual(
			directory.tools
				.filter((t) => t.toolId.startsWith(deviceId) && t.name.startsWith("local_"))
				.map((t) => t.name)
				.sort(),
			["local_edit", "local_glob", "local_grep", "local_read", "local_write"],
		);
	}
	const invoke = (device, name, args) =>
		mcp("invoke_device_tool", { toolId: `${device.deviceId}/local_${name}`, arguments: args });
	const args = { path: "same.md" };
	assert.equal((await invoke(left, "read", args)).content, "左侧项目");
	const { content, revision } = await invoke(right, "read", args);
	assert.equal(content, "右侧项目");
	const update = { ...args, content: "只修改右侧", expectedRevision: revision };
	const denied = invoke(right, "write", update);
	const card = chat.locator("#approvals article").filter({ hasText: "local_write" });
	await card.waitFor();
	assert.match(await card.textContent(), /右侧项目/);
	await card.getByRole("button", { name: "拒绝 local_write", exact: true }).click();
	assert.ok((await denied).error);
	assert.equal((await invoke(right, "read", args)).revision, revision);
	const pending = invoke(right, "write", update);
	await card.getByRole("button", { name: "批准 local_write", exact: true }).click();
	assert.equal((await pending).operation, "update");
	assert.equal((await invoke(left, "read", args)).content, "左侧项目");
	assert.equal((await invoke(right, "read", args)).content, "只修改右侧");
	await right.page.locator("#revoke-directory").click();
	await right.page.waitForFunction(() => document.querySelector("#workspace-status").textContent.includes("已撤销"));
	assert.ok((await invoke(right, "read", args)).error);
	assert.equal((await invoke(left, "read", args)).content, "左侧项目");
});
