/** 从空目录验证 Workstation 运行包、确认闸门以及重启恢复。 */
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { target, unpackWorkstation } from "./kit/workstation-runtime-fixture.mjs";

function requests(web, cookies, protocolVersion) {
	async function fetchPath(path, method = "GET", input, signal) {
		const response = await fetch(new URL(path, web), {
			method,
			headers: {
				Origin: new URL(web).origin,
				cookie: [...cookies.values()].join("; "),
				"content-type": "application/json",
				"x-kit-protocol-version": protocolVersion,
			},
			body: input === undefined ? undefined : JSON.stringify(input),
			signal: signal ?? AbortSignal.timeout(8_000),
		});
		for (const header of response.headers.getSetCookie()) {
			const cookie = header.split(";", 1)[0];
			cookies.set(cookie.split("=", 1)[0], cookie);
		}
		return response;
	}
	return {
		fetch: fetchPath,
		async data(path, method, input) {
			const response = await fetchPath(path, method, input);
			const body = await response.json();
			assert.ok(response.ok, `${method ?? "GET"} ${path} (${response.status}) ${JSON.stringify(body.error)}`);
			return body.data;
		},
	};
}

async function unlock(run, cookies, protocolVersion) {
	const client = requests(run.web, cookies, protocolVersion);
	const ticket = new URLSearchParams(new URL(run.launch).hash.slice(1)).get("ticket");
	assert.equal((await client.data("/api/personal/bootstrap", "POST", { ticket })).connection, "demo");
	assert.equal((await client.fetch("/api/personal/bootstrap", "POST", { ticket })).status, 401);
	return client;
}

const confirmation = (plan) => ({ plan_id: plan.plan_id, confirm_token: plan.confirm_token });

async function createAgent(client, name) {
	const draft = await client.data("/api/personal/drafts", "POST");
	const path = `/api/personal/drafts/${draft.draft_id}`;
	await client.data(path, "PUT", { name, model: "qwen-plus", instructions: name, base_revision: draft.base_revision });
	const plan = await client.data(`${path}/plan`, "POST");
	assert.ok(plan.diff.length);
	assert.equal((await client.fetch(`${path}/publish`, "POST", { plan_id: plan.plan_id })).status, 400);
	const operation = await client.data(`${path}/publish`, "POST", confirmation(plan));
	const replay = await client.fetch(`${path}/publish`, "POST", confirmation(plan));
	assert.ok([409, 428].includes(replay.status), `发布重放应被拒绝，收到 ${replay.status}`);
	let state;
	for (let attempt = 0; attempt < 60; attempt++) {
		state = await client.data(`/api/personal/operations/${operation.operation_id}`);
		if (state.status === "succeeded" || state.status === "failed") break;
		await delay(100);
	}
	assert.equal(state?.status, "succeeded", JSON.stringify(state?.error));
	const receipt = await client.data(path);
	assert.equal(receipt.status, "published");
	assert.ok(receipt.resources.find((resource) => resource.type === "agent")?.version);
	assert.equal(
		(await client.data("/api/kit/agents")).some((entry) => entry.display_name === name),
		false,
	);
	const planListing = await client.data(`${path}/listing/plan`, "POST");
	const entry = await client.data(`${path}/listing`, "POST", confirmation(planListing));
	assert.ok(entry.agent_version > 0);
	assert.equal((await client.fetch(`${path}/listing`, "POST", confirmation(planListing))).status, 428);
	return entry;
}

async function chat(client, entry) {
	const session = await client.data("/api/kit/sessions", "POST", { agent_slug: entry.slug, title: entry.display_name });
	const path = `/api/kit/sessions/${session.session_id}`;
	const stream = await client.fetch(`${path}/stream`, "GET", undefined, AbortSignal.timeout(15_000));
	assert.equal(stream.status, 200);
	const reader = stream.body.getReader();
	const decoder = new TextDecoder();
	let events = "";
	const readUntil = async (marker) => {
		while (!events.includes(marker)) {
			const { done, value } = await reader.read();
			assert.equal(done, false, `流结束前未收到 ${marker}`);
			events += decoder.decode(value, { stream: true });
		}
	};
	try {
		await readUntil("event: ready");
		await client.data(`${path}/messages`, "POST", { text: `你好，${entry.display_name}` });
		await readUntil("这是 mock gateway 的流式回答");
		await readUntil('"status":"idle"');
	} finally {
		await reader.cancel();
	}
	return session;
}

const fixture = await unpackWorkstation(process.argv[2]);
let run;
try {
	const setup = await fixture.start({});
	try {
		const client = requests(setup.web, new Map(), "");
		const ticket = new URLSearchParams(new URL(setup.launch).hash.slice(1)).get("ticket");
		assert.equal((await client.data("/api/personal/bootstrap", "POST", { ticket })).connection, "setup");
		assert.equal((await client.fetch("/api/personal/drafts", "POST")).status, 409);
	} finally {
		assert.equal(await setup.stop(), 0);
	}
	run = await fixture.start();
	assert.match(await fetch(run.web).then((response) => response.text()), /OpenAgentKit Workstation/);
	const config = await fetch(new URL("/api/config", run.web)).then((response) => response.json());
	assert.equal(config.data.gateway, "mock");
	assert.equal(config.data.auth.mode, "member");
	for (const path of ["/console", "/api/admin/agents", "/openapi.json"]) {
		assert.equal((await fetch(new URL(path, run.web))).status, 404, path);
	}
	await assert.rejects(access(join(fixture.runtime, "sites", "console")), { code: "ENOENT" });
	await access(join(fixture.state, "data", "mock", "kit.sqlite"));
	assert.equal((await fetch(new URL("/api/personal/drafts", run.web))).status, 401);
	assert.equal(
		(
			await fetch(new URL("/api/personal/bootstrap", run.web), {
				method: "POST",
				headers: { Origin: "http://localhost:1" },
			})
		).status,
		403,
	);
	const cookies = new Map();
	const client = await unlock(run, cookies, config.data.protocolVersion);
	assert.deepEqual(await client.data("/api/kit/agents"), []);
	const sessions = [];
	for (const name of ["写作助手", "数据助手"]) {
		const entry = await createAgent(client, name);
		sessions.push(await chat(client, entry));
	}
	assert.ok(cookies.get("kit_subject")?.startsWith("kit_subject=anon_"));
	assert.equal(await run.stop(), 0);
	run = await fixture.start();
	assert.equal((await requests(run.web, cookies, config.data.protocolVersion).fetch("/api/kit/agents")).status, 401);
	const restarted = await unlock(run, cookies, config.data.protocolVersion);
	assert.equal((await restarted.data("/api/kit/agents")).length, 2);
	for (const session of sessions) {
		const path = `/api/kit/sessions/${session.session_id}/events`;
		const response = await restarted.fetch(path);
		assert.equal(response.status, 200);
		assert.match(await response.text(), /这是 mock gateway 的流式回答/u);
	}
	const provider = JSON.parse(await readFile(join(fixture.state, "data", "mock", "mock-provider.json"), "utf8"));
	assert.equal(provider.resources.filter((resource) => resource.type === "agent").length, 2);
	assert.equal(await run.stop(), 0);
	await assert.rejects(fetch(new URL("/healthz", run.web)));
	run = undefined;
	console.log(`[web-runtime] ${target} 已验证工作台创建、发布、上架、对话、重启恢复与退出`);
} finally {
	await run?.stop();
	await fixture.dispose();
}
