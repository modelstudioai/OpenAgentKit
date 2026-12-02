import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, on, once } from "node:events";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { startDemo } from "../demo/server.mjs";
import { createNodeClient } from "../dist/node.js";

// Only the upstream model is simulated. Its device calls use the deployed MCP endpoint.
function projectAgent(centerUrl, port) {
	const sessions = new Map();
	async function call(session, name, args) {
		const reply = await fetch(`${centerUrl()}/v1/mcp`, {
			method: "POST",
			headers: { "content-type": "application/json", "X-Collab-Session": session.token },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: randomUUID(),
				method: "tools/call",
				params: { name, arguments: args },
			}),
		});
		const body = await reply.json();
		const result = body.result;
		if (!result || result.isError) throw new Error(result?.content[0].text ?? JSON.stringify(body.error));
		return JSON.parse(result.content[0].text);
	}
	async function answer(session, text) {
		const { tools } = await call(session, "list_device_tools", {});
		const tool = tools.find((row) => row.name === "local_bash");
		assert.ok(tool);
		const args =
			text === "停止项目"
				? { action: "stop", job_id: session.job }
				: { command: "pnpm dev", run_in_background: true, port };
		const job = await call(session, "invoke_device_tool", { toolId: tool.toolId, arguments: args });
		session.job = job.job_id;
		return text === "停止项目" ? "项目已停止" : job.url;
	}
	return {
		async create(token) {
			const id = `sesn_${randomUUID()}`;
			sessions.set(id, { token, events: new EventEmitter(), items: [], status: "idle" });
			return { id, status: "idle" };
		},
		async get(id) {
			const session = sessions.get(id);
			return { id, status: session.status, revision: String(session.items.length) };
		},
		async items(id) {
			return { data: sessions.get(id).items, next_page: null };
		},
		async send(id, text) {
			const session = sessions.get(id);
			const append = (role, value) => {
				const item = {
					id: randomUUID(),
					type: "message",
					role,
					status: "completed",
					content: [{ type: "text", text: value }],
				};
				session.items.push(item);
				session.events.emit("event", item);
			};
			session.status = "running";
			append("user", text);
			void answer(session, text)
				.catch((error) => error.message)
				.then((value) => {
					session.status = "idle";
					append("assistant", value);
				});
		},
		async *watch(id, signal, ready) {
			const events = on(sessions.get(id).events, "event", { signal });
			try {
				await ready();
				for await (const [event] of events) yield event;
			} catch (error) {
				if (!signal.aborted) throw error;
			} finally {
				await events.return();
			}
		},
	};
}

const databaseUrl = process.env.COLLAB_TEST_DATABASE_URL;
const executablePath = process.env.COLLAB_TEST_CHROME;

test("PC 聊天页一次批准即可在 Node 启动或停止同一后台项目", {
	skip: !databaseUrl || !executablePath || process.platform !== "darwin",
	timeout: 90_000,
}, async (t) => {
	await promisify(execFile)("pnpm", ["run", "demo:pc:build"], { cwd: new URL("..", import.meta.url) });
	const project = await realpath(await mkdtemp(join(tmpdir(), "collab-chat-project-")));
	const server = createServer();
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const port = server.address().port;
	await new Promise((resolve) => server.close(resolve));
	await writeFile(join(project, "package.json"), JSON.stringify({ scripts: { dev: "node server.mjs" } }));
	await writeFile(
		join(project, "server.mjs"),
		`import { createServer } from "node:http"; createServer((_, res) => res.end("project-ready")).listen(${port}, "127.0.0.1");`,
	);
	let demo;
	let node;
	let browser;
	t.after(async () => {
		try {
			await node?.disconnect();
		} finally {
			await Promise.allSettled([browser?.close(), demo?.stop()]);
			await rm(project, { recursive: true, force: true });
		}
	});
	demo = await startDemo({ databaseUrl, agents: projectAgent(() => demo.centerUrl, port) });
	browser = await chromium.launch({ executablePath });
	const page = await browser.newPage();
	await page.goto(`${demo.uiUrl}/pc/`);
	await page.getByLabel("设备配对码").fill(await demo.makeCode(["chat"]));
	await page.getByRole("button", { name: "配对", exact: true }).click();
	await page.getByRole("button", { name: "新建会话" }).click();
	await page.waitForFunction(() => !!document.querySelector("select")?.value);
	const sessionId = await page.getByLabel("当前会话").inputValue();
	node = createNodeClient({ baseUrl: demo.centerUrl });
	await node.connect(await node.pair(await demo.makeCode(["tools"]), "开发电脑"));
	await node.registerLocalTools({ sessionId, root: project, bash: true });

	const send = async (text) => {
		const input = page.locator('[contenteditable="true"]');
		await input.fill(text);
		await input.press("Enter");
	};
	const card = page.locator("article").filter({ has: page.getByRole("button", { name: "批准 local_bash" }) });
	const url = `http://127.0.0.1:${port}`;
	await send("拒绝启动");
	await card.getByText("pnpm dev", { exact: true }).waitFor();
	await card.getByRole("button", { name: "拒绝 local_bash" }).click();
	await page.getByText("User denied tool execution", { exact: true }).waitFor();
	await assert.rejects(fetch(url));

	await send("启动项目");
	await card.getByText("pnpm dev", { exact: true }).waitFor();
	assert.ok((await card.innerText()).includes(project));
	await assert.rejects(fetch(url));
	await card.getByRole("button", { name: "批准 local_bash" }).click();
	await page.getByText(url, { exact: true }).waitFor();
	assert.equal(await (await fetch(url)).text(), "project-ready");

	await page.reload();
	await page.getByText(url, { exact: true }).waitFor();
	assert.equal(await (await fetch(url)).text(), "project-ready");
	await send("停止项目");
	await card.getByText("pnpm dev", { exact: true }).waitFor();
	await card.getByText("停止后台任务", { exact: true }).waitFor();
	await card.getByRole("button", { name: "批准 local_bash" }).click();
	await page.getByText("项目已停止", { exact: true }).waitFor();
	await assert.rejects(fetch(url));
});
