import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { createApp, createDeviceHost, type DeviceRoutingPolicy } from "../src/app.ts";
import type { KitRuntimeServices } from "../src/app-env.ts";
import { controllerContracts } from "../src/http/routes.ts";
import { loadDeviceModule } from "../src/module/device-host.ts";
import { maintainAccount } from "../src/service/shared/account-maintenance.ts";
import { StoreDatabase } from "../src/store/database.ts";
import { KIT_DEVICE_DISPATCH, KIT_DEVICE_QUEUE, KIT_SERVICES } from "../src/utils/injection-tokens.ts";
import { testConfig } from "./helpers/config.ts";
import { loginHeaders, readLogin, testHeaders } from "./helpers/cookie.ts";

const scope = { name: "Mac mini", project: "项目-A", defaultAgent: "qoder", agents: ["codex", "qoder"], write: true };
const ownerRoute = "/api/kit/devices";
const jobs = "/api/kit/device-jobs";
const worker = "/api/kit/device-worker";
const secret = () => randomBytes(32).toString("base64url");
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const handle of cleanup.splice(0).reverse()) await handle();
	vi.restoreAllMocks();
});

async function setup(enabled = true, deviceApplication?: import("@openagentkit/device-sdk/channel").DeviceApplication) {
	const root = await mkdtemp(join(tmpdir(), "kit-device-http-"));
	cleanup.push(() => rm(root, { recursive: true, force: true }));
	const directory = join(root, "queue");
	const env = {
		KIT_DATA_DIR: join(root, "kit"),
		KIT_GATEWAY: "mock",
		KIT_DEVICE_WORKER_DIR: enabled ? directory : undefined,
	};
	const config = testConfig(env);
	const app = await createApp(config, [], { deviceApplication });
	cleanup.push(() => app.close());
	await app.listen(0, "127.0.0.1");
	const address = (app.getHttpServer() as Server).address();
	if (!address || typeof address === "string") throw Error("缺少测试回环端口");
	const origin = `http://127.0.0.1:${address.port}`;
	const services = app.get<KitRuntimeServices>(KIT_SERVICES);
	const request = (path: string, headers: Record<string, string> = {}, body?: unknown) =>
		fetch(origin + path, {
			headers: { ...(body !== undefined && { "content-type": "application/json" }), ...headers },
			method: body === undefined ? "GET" : "POST",
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	async function login(username: string) {
		const credentials = { username, password: `Kit1!${randomBytes(18).toString("base64url")}` };
		await services.members.create({ ...credentials, display_name: username, password_mode: "custom" }, "test");
		const auth = await readLogin(await request("/api/kit/auth/login", loginHeaders, credentials));
		return { owner: auth.member.member_id, headers: testHeaders(auth.credential) };
	}
	async function pair(headers: Record<string, string>, name = scope.name, autoWrite = false) {
		const invitation = { ...scope, name, ...(autoWrite && { autoWrite: true }) };
		const invite = await request(`${ownerRoute}/invite`, headers, invitation);
		expect(invite.status).toBe(200);
		expect(invite.headers.get("cache-control")).toContain("no-store");
		const {
			data: { code },
		} = (await invite.json()) as { data: { code: string } };
		const response = await request(`${worker}/pair`, {}, { code });
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("no-store");
		const { data } = (await response.json()) as { data: { deviceId: string; token: string; scope: typeof scope } };
		expect(data.scope).toEqual(invitation);
		return { headers: bearer(data.token), deviceId: data.deviceId, code };
	}
	return { app, services, request, login, pair, config, env, directory, database: app.get(StoreDatabase) };
}

it("默认关闭，不创建队列；启用后拒绝异常租期配置", async () => {
	const { app, services, request, env, directory } = await setup(false);
	expect(services).not.toHaveProperty("deviceDispatch");
	expect(() => app.get(KIT_DEVICE_DISPATCH)).toThrow();
	expect(() => app.get(KIT_DEVICE_QUEUE)).toThrow();
	expect(() => createDeviceHost(app, { owner: "member", workspace: "kit" })).toThrow("后台设备服务未启用");
	expect((await request(ownerRoute)).status).toBe(404);
	expect((await request(jobs)).status).toBe(404);
	expect((await request(`${worker}/pair`, {}, {})).status).toBe(404);
	expect(existsSync(directory)).toBe(false);
	const enabled = { ...env, KIT_DEVICE_WORKER_DIR: directory };
	for (const ttl of ["-1", "NaN", "29999", "86400001"]) {
		expect(() => testConfig({ ...enabled, KIT_DEVICE_JOB_TTL_MS: ttl })).toThrow("KIT_DEVICE_JOB_TTL_MS");
	}
	expect(testConfig({ ...enabled, KIT_DEVICE_JOB_TTL_MS: "30000" }).deviceWorker).toEqual({ directory, ttlMs: 30000 });
});

it("启用时实际注册全部 15 个设备操作，OpenAPI 与发布合同相同", async () => {
	const { app, request, services } = await setup();
	const { deviceControllers } = await loadDeviceModule();
	expect(app.get(KIT_DEVICE_DISPATCH)).toBe(services.deviceDispatch);
	expect(app.get(KIT_DEVICE_QUEUE)).toBeDefined();
	for (const controller of deviceControllers) expect(app.get(controller)).toBeInstanceOf(controller);
	const routes = controllerContracts(deviceControllers);
	expect(routes).toHaveLength(15);
	for (const { path, access } of routes) {
		if (path.startsWith(`${worker}/`)) expect(access.kind).toBe("worker");
		else expect(access).toEqual({ kind: "member", requiresDeviceWorker: true });
	}
	const current = await request("/openapi.json");
	expect(current.status).toBe(200);
	const published = JSON.parse(await readFile("openapi.json", "utf8"));
	delete published.paths["/api/kit/device-app/invoke"];
	delete published.paths["/api/kit/device-worker/exchange"];
	delete published.paths["/api/kit/devices/{deviceId}/default"];
	expect(await current.json()).toEqual(published);
	expect((await request("/api/kit/device-app/invoke", {}, {})).status).toBe(404);
});

it("设备目录只能由一个应用调度，初始化失败及正常关停后都能再次接管", async () => {
	const root = await mkdtemp(join(tmpdir(), "kit-exclusive-"));
	cleanup.push(() => rm(root, { recursive: true, force: true }));
	const config = (name: string) =>
		testConfig({
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: join(root, name),
			KIT_DEVICE_WORKER_DIR: join(root, "devices"),
		});
	// 将策略绑定失败放在获取目录锁和创建调度器之后，验证半初始化应用的清理。
	await expect(createApp(config("failed"), [], { deviceRouting: {} as DeviceRoutingPolicy })).rejects.toThrow();
	const app = await createApp(config("first"), [], { deviceRouting: () => ({ reject: "invalid_request" }) });
	try {
		const host = createDeviceHost(app, { owner: "member", workspace: "test" });
		await expect(host.authorize("unknown")).rejects.toBeDefined();
		await expect(createApp(config("second"))).rejects.toThrow();
	} finally {
		await app.close();
	}
	const next = await createApp(config("second"));
	await next.close();
});

it("邀请码一次消费，员工、设备和浏览器来源相互隔离，撤销使设备停止领单", async () => {
	const { request, login, pair } = await setup();
	const a = await login("device-owner");
	const b = await login("device-observer");
	const invite = `${ownerRoute}/invite`;
	expect((await request(invite, {}, scope)).status).toBe(401);
	for (const invalid of [
		{ owner: b.owner },
		{ name: ".." },
		{ project: "src/other" },
		{ agents: ["codex", "codex"] },
		{ defaultAgent: "qwenwork" },
		{ write: false, autoWrite: true },
		{ autoWrite: false },
	]) {
		expect((await request(invite, a.headers, { ...scope, ...invalid })).status).toBe(400);
	}
	const d = await pair(a.headers);
	expect((await request(`${worker}/pair`, {}, { code: d.code })).status).toBe(401);
	expect((await request(`${worker}/pair`, d.headers, { code: d.code })).status).toBe(401);
	expect((await request(ownerRoute, d.headers)).status).toBe(401);
	expect((await request(`${worker}/claim`, a.headers, {})).status).toBe(403);
	expect((await request(`${worker}/claim`, { ...d.headers, origin: loginHeaders.origin }, {})).status).toBe(403);
	expect((await request(`${worker}/claim`, bearer(secret()), {})).status).toBe(401);
	expect((await request(`${worker}/claim`, d.headers, { waitMs: 15001 })).status).toBe(400);
	const heartbeat = `${worker}/heartbeat`;
	const bad = await request(heartbeat, d.headers, { ready: ["codex"], "must-not-echo": true });
	expect(bad.status).toBe(400);
	expect(await bad.text()).not.toContain("must-not-echo");
	expect((await request(heartbeat, d.headers, { ready: ["qwenwork"] })).status).toBe(403);
	expect((await request(heartbeat, d.headers, { ready: ["codex"] })).status).toBe(200);
	expect(await (await request(`${worker}/claim`, d.headers, {})).json()).toEqual({ data: null });
	const response = await request(ownerRoute, a.headers);
	expect(await response.json()).toEqual({
		data: [{ ...scope, deviceId: d.deviceId, ready: ["codex"], revoked: false, lastSeen: expect.any(Number) }],
	});
	expect(await (await request(ownerRoute, b.headers)).json()).toEqual({ data: [] });
	const revoke = `${ownerRoute}/${d.deviceId}/revoke`;
	expect((await request(revoke, b.headers, {})).status).toBe(404);
	expect((await request(revoke, a.headers, {})).status).toBe(200);
	expect((await request(`${worker}/claim`, d.headers, {})).status).toBe(401);
	expect((await request(heartbeat, d.headers, { ready: [] })).status).toBe(401);
});

async function stageWrite(autoWrite = false) {
	const harness = await setup();
	const { request, login, pair, services } = harness;
	const a = await login("dispatch-owner");
	const b = await login("dispatch-observer");
	const device = await pair(a.headers, scope.name, autoWrite);
	await request(`${worker}/heartbeat`, device.headers, { ready: ["codex", "qoder"] });
	await services.catalog.upsert({ slug: "device", display_name: "Device", remote_agent_id: "agent_mock_assistant" });
	await services.catalog.setStatus("device", "listed");
	const { session_id: sessionId } = await services.kitSessions.create(a.owner, { agent_slug: "device" });
	const input = { sessionId, text: "修改本机报告", clientMessageId: randomUUID(), deviceId: device.deviceId };
	const post = (data: unknown) => request(jobs, a.headers, data);
	expect((await post(input)).status).toBe(400);
	expect((await post({ ...input, agent: "codex" })).status).toBe(400);
	expect((await post({ ...input, channel: true })).status).toBe(400);
	expect((await request(jobs, b.headers, input)).status).toBe(404);
	const trace: SessionEvent[] = [];
	let pending = "";
	const preview = { agent: "qoder", project: scope.project, objective: "测试修改", path: "report.txt", write: true };
	const { gateway } = services;
	// 仅替换 Provider 事件，其余使用真实 Nest、Cookie、成员归属、调度器和本机队列。
	vi.spyOn(gateway, "getLocalTools").mockImplementation(async () => ({
		status: "idle",
		mode: "unsupported",
		deviceAgent: true,
		requiresAction: !!pending,
		pendingIds: pending ? [pending] : [],
	}));
	vi.spyOn(gateway, "listEvents").mockImplementation(async () => ({ events: [...trace], next_page_token: null }));
	vi.spyOn(gateway, "sendMessage").mockImplementation(async (_id, { text }) => {
		const data = JSON.parse(text.split("\n").at(-1)!);
		const [target] = data.targets;
		expect(target).toMatchObject({ device: scope.name, agent: "qoder" });
		expect(target).not.toHaveProperty("local");
		expect(text).not.toContain(device.deviceId);
		const write = data.request === input.text;
		const turn = write ? "user" : "read-user";
		pending = write ? "call" : "read-call";
		trace.push(
			{ type: "message", role: "user", event_id: turn, content: [{ type: "text", text }] },
			{
				type: "function_call",
				role: "assistant",
				event_id: write ? "request" : "read-request",
				content: [
					{
						type: "data",
						data: {
							name: "run_local_agent",
							call_id: pending,
							arguments: {
								round: data.round,
								target: target.target,
								objective: write ? preview.objective : "测试读取",
								path: preview.path,
								write,
							},
						},
					},
				],
			},
		);
		return { event_ids: [turn] };
	});
	const interrupt = vi.spyOn(gateway, "interrupt").mockImplementation(async () => {
		pending = "";
		trace.push({ type: "interrupt", event_id: "stop" });
		return undefined;
	});
	const output = vi.spyOn(gateway, "sendFunctionOutput").mockImplementation(async (_id, result) => {
		trace.push({
			type: "function_call_output",
			role: "tool",
			event_id: "out",
			content: [{ type: "data", data: { call_id: result.call_id, output: result.output } }],
		});
		pending = "";
		return { event_ids: ["out"] };
	});
	const other = await pair(b.headers);
	expect((await post({ ...input, deviceId: other.deviceId })).status).toBe(400);
	expect(gateway.sendMessage).not.toHaveBeenCalled();
	const submitted = await post(input);
	expect(submitted.status).toBe(202);
	const readJobs = async () =>
		(
			(await (await request(`${jobs}?sessionId=${sessionId}`, a.headers)).json()) as {
				data: { jobId: string; state: string }[];
			}
		).data;
	await expect.poll(async () => (await readJobs())[0]?.state).toBe("awaiting_approval");
	const [item] = await readJobs();
	expect(item).not.toHaveProperty("owner");
	expect(item).not.toHaveProperty("requestDigest");
	expect(item).not.toHaveProperty("objective");
	expect(await (await request(jobs, b.headers)).json()).toEqual({ data: [] });
	const jobPath = `${jobs}/${item!.jobId}`;
	for (const action of ["approve", "cancel", "preview"]) {
		expect((await request(`${jobPath}/${action}`, b.headers, action === "preview" ? undefined : {})).status).toBe(404);
	}
	const detail = await request(`${jobPath}/preview`, a.headers);
	expect(detail.headers.get("cache-control")).toContain("no-store");
	expect(await detail.json()).toEqual({ data: preview });
	expect(await (await request(`${worker}/claim`, device.headers, {})).json()).toEqual({ data: null });
	function switchTurn() {
		pending = "other-call";
		trace.push(
			{ type: "message", role: "user", event_id: "other-user" },
			{
				type: "function_call",
				role: "assistant",
				event_id: "other-request",
				content: [{ type: "data", data: { name: "run_local_agent", call_id: pending } }],
			},
		);
	}
	return { ...harness, a, b, device, jobPath, readJobs, output, preview, interrupt, sessionId, switchTurn };
}

it("未提供宿主审批策略时，自动写入请求仍待人工批准，设备可以主动收紧权限", async () => {
	const { request, device, readJobs, a } = await stageWrite(true);
	const claim = (body: unknown) => request(`${worker}/claim`, device.headers, body);
	expect((await claim({ autoWrite: true, autoJobId: randomUUID() })).status).toBe(400);
	expect(await (await claim({ autoWrite: true })).json()).toEqual({ data: null });
	expect((await readJobs())[0]?.state).toBe("awaiting_approval");
	const heartbeat = await request(`${worker}/heartbeat`, device.headers, { ready: ["qoder"], readOnly: true });
	expect(heartbeat.status).toBe(200);
	expect((await readJobs())[0]?.state).toBe("revoked");
	const { data } = (await (await request(ownerRoute, a.headers)).json()) as { data: (typeof scope)[] };
	expect(data[0]).toMatchObject({ deviceId: device.deviceId, write: false });
	expect(data[0]).not.toHaveProperty("autoWrite");
});

it("设备降为只读后结束原写入待办，同一会话可以继续派发只读任务", async () => {
	const { request, a, device, readJobs, interrupt, output, sessionId } = await stageWrite();
	const heartbeat = () => request(`${worker}/heartbeat`, device.headers, { ready: ["qoder"], readOnly: true });
	expect((await heartbeat()).status).toBe(200);
	expect((await readJobs())[0]?.state).toBe("revoked");
	await expect.poll(() => interrupt.mock.calls, { timeout: 3000 }).toEqual([[sessionId]]);
	expect(output).not.toHaveBeenCalled();

	const next = await request(jobs, a.headers, {
		sessionId,
		text: "只读查看本机报告",
		clientMessageId: randomUUID(),
		deviceId: device.deviceId,
	});
	expect(next.status).toBe(202);
	expect((await heartbeat()).status).toBe(200);
	const claimed = await request(`${worker}/claim`, device.headers, { waitMs: 1000 });
	expect(await claimed.json()).toMatchObject({
		data: { deviceId: device.deviceId, objective: "测试读取", write: false },
	});
	expect(interrupt).toHaveBeenCalledOnce();
});

it("降权后进入中断流程时 MA 已换轮，不中断新的待办", async () => {
	const { services, request, device, interrupt, output, sessionId, switchTurn } = await stageWrite();
	const { kitSessions, gateway } = services;
	const run = kitSessions.interrupt.bind(kitSessions);
	const checked = vi.fn();
	vi.spyOn(kitSessions, "interrupt").mockImplementationOnce((...args) => {
		// 首次核验时仍是原写任务，进入会话内的最后一次核验前已切换到其他调用。
		switchTurn();
		return run(...args).finally(checked);
	});
	const response = await request(`${worker}/heartbeat`, device.headers, { ready: ["qoder"], readOnly: true });
	expect(response.status).toBe(200);
	await expect.poll(() => checked.mock.calls.length, { timeout: 3000 }).toBe(1);
	expect(interrupt).not.toHaveBeenCalled();
	expect(output).not.toHaveBeenCalled();
	expect((await gateway.getLocalTools(sessionId)).pendingIds).toEqual(["other-call"]);
});

it("审批前只能本人预览，领取和开工绑定设备与租约，终态重复提交只回填一次", async () => {
	const { a, device, request, pair, jobPath, readJobs, output, preview } = await stageWrite();
	const second = await pair(a.headers, "other");
	expect((await request(`${jobPath}/approve`, a.headers, { write: true })).status).toBe(400);
	expect((await request(`${jobPath}/approve`, a.headers, {})).status).toBe(200);
	const claimed = await request(`${worker}/claim`, device.headers, { waitMs: 1 });
	const { data } = (await claimed.json()) as { data: { jobId: string; lease: string } };
	expect(data).toMatchObject(preview);
	const ref = { jobId: data.jobId, lease: data.lease };
	expect((await request(`${worker}/ack`, second.headers, ref)).status).toBe(404);
	expect((await request(`${worker}/start`, device.headers, ref)).status).toBe(409);
	expect((await request(`${worker}/ack`, device.headers, ref)).status).toBe(200);
	expect((await request(`${worker}/start`, device.headers, { ...ref, lease: secret() })).status).toBe(409);
	expect((await request(`${worker}/start`, device.headers, ref)).status).toBe(200);
	const result = { ...ref, status: "done", text: "synthetic-result" };
	const complete = async () =>
		(
			(await (await request(`${worker}/result`, device.headers, result)).json()) as {
				data: { receipt: string; state: string; settled: boolean };
			}
		).data;
	const receipt = await complete();
	expect(receipt).toMatchObject({ state: "delivered", settled: true });
	expect(await complete()).toEqual(receipt);
	expect(output).toHaveBeenCalledTimes(1);
	const [job] = await readJobs();
	expect(job).toMatchObject({ state: "delivered", receipt: receipt.receipt });
	expect(job).not.toHaveProperty("resultDigest");
	expect(JSON.stringify(job)).not.toContain("synthetic-result");
});

it("取消通知已领取的设备，不发启动许可", async () => {
	const { a, request, device, jobPath } = await stageWrite();
	await request(`${jobPath}/approve`, a.headers, {});
	const { data } = (await (await request(`${worker}/claim`, device.headers, {})).json()) as {
		data: { jobId: string; lease: string };
	};
	const ref = { jobId: data.jobId, lease: data.lease };
	const cancelled = await request(`${jobPath}/cancel`, a.headers, {});
	expect(await cancelled.json()).toMatchObject({ data: { state: "cancelled" } });
	expect(await (await request(`${worker}/heartbeat`, device.headers, { ready: ["qoder"], ref })).json()).toEqual({
		data: { cancelled: true },
	});
	expect((await request(`${worker}/start`, device.headers, ref)).status).toBe(409);
});

it.each(["claim", "start", "start-pending"])("停用成员后，原有设备令牌不能继续 %s", async (phase) => {
	const { a, request, device, jobPath, services, database, config, output } = await stageWrite();
	expect((await request(`${jobPath}/approve`, a.headers, {})).status).toBe(200);
	let ref: { jobId: string; lease: string } | undefined;
	if (phase !== "claim") {
		const claimed = await request(`${worker}/claim`, device.headers, {});
		expect(claimed.status).toBe(200);
		const { data } = (await claimed.json()) as { data: { jobId: string; lease: string } };
		ref = { jobId: data.jobId, lease: data.lease };
		expect((await request(`${worker}/ack`, device.headers, ref)).status).toBe(200);
	}
	// 只停用员工，保留原有目录授权和设备令牌，验证不能继续沿用先前批准。
	const disable = () => maintainAccount(database, config, a.owner, "disable");
	if (phase === "start-pending") {
		// 首次成员核验已通过，在 MA 的远程状态回读期间停用账号，签发许可前仍应拒绝。
		vi.mocked(services.gateway.getLocalTools).mockImplementationOnce(async () => {
			await disable();
			return { status: "idle", mode: "unsupported", deviceAgent: true, requiresAction: true, pendingIds: ["call"] };
		});
	} else await disable();
	const denied = await request(`${worker}/${ref ? "start" : "claim"}`, device.headers, ref ?? {});
	expect((await request(ownerRoute, a.headers)).status).toBe(401);
	expect((await request(`${worker}/heartbeat`, device.headers, { ready: ["qoder"], ref })).status).toBe(403);
	await expect(services.kitSessions.requireActiveDeviceMember("missing")).rejects.toMatchObject({ code: "forbidden" });
	expect(denied.status).toBe(403);
	expect(await denied.json()).toMatchObject({ error: { code: "forbidden" } });
	if (!services.deviceDispatch) throw new Error("设备服务未装配");
	const [job] = await services.deviceDispatch.jobs(a.owner);
	expect(job?.startedAt).toBeUndefined();
	expect(output).not.toHaveBeenCalled();
});

it("安装应用后只向成员开放扩展，身份取自登录态，默认执行器不能越过配对范围", async () => {
	const invoke = vi.fn(async (owner: string) => owner);
	const { request, login, pair } = await setup(true, { invoke });
	const a = await login("application-owner"),
		b = await login("application-peer");
	const device = await pair(a.headers);
	const path = "/api/kit/device-app/invoke";
	expect((await request(path, {}, { action: "status" })).status).toBe(401);
	expect((await request(path, device.headers, { action: "status" })).status).not.toBe(200);
	expect((await request(path, a.headers, { action: "status", owner: b.owner })).status).toBe(400);
	expect(await (await request(path, a.headers, { action: "status", input: { owner: b.owner } })).json()).toEqual({
		data: a.owner,
	});
	expect(invoke).toHaveBeenCalledOnce();
	const update = `${ownerRoute}/${device.deviceId}/default`;
	expect((await request(update, b.headers, { agent: "codex" })).status).toBe(404);
	expect((await request(update, a.headers, { agent: "other" })).status).toBe(409);
	expect((await request(update, a.headers, { agent: "codex" })).status).toBe(200);
	expect(await (await request(ownerRoute, a.headers)).json()).toMatchObject({ data: [{ defaultAgent: "codex" }] });
	expect(await (await request("/openapi.json")).json()).toEqual(JSON.parse(await readFile("openapi.json", "utf8")));
});

it("设备应用通道必须另行授权，在途撤权时不交出待办，成员与页面身份不能代替设备", async () => {
	let allow = "";
	let observed: { owner: string; deviceId: string } | undefined;
	let enter!: () => void, release!: () => void;
	const started = new Promise<void>((r) => {
		enter = r;
	});
	const done = new Promise<void>((r) => {
		release = r;
	});
	const { request, login, pair } = await setup(true, {
		invoke: async () => null,
		deviceChannel: {
			accepts: (d) => d.deviceId === allow,
			async exchange(d, input) {
				observed = d;
				if (input === "wait") {
					enter();
					await done;
				}
				return "ok";
			},
		},
	});
	const a = await login("connector-member"),
		d = await pair(a.headers);
	const exchange = (headers: Record<string, string>, input: unknown = "test") =>
		request(`${worker}/exchange`, headers, { input });
	expect((await exchange(d.headers)).status).toBe(403);
	allow = d.deviceId;
	expect((await exchange(a.headers)).status).not.toBe(200);
	expect((await exchange(d.headers, { owner: "someone-else", deviceId: "spoof" })).status).toBe(200);
	expect(observed).toEqual({ owner: a.owner, deviceId: d.deviceId });
	const pending = exchange(d.headers, "wait");
	await started;
	await request(`${ownerRoute}/${d.deviceId}/revoke`, a.headers, {});
	release();
	expect((await pending).status).toBe(401);
});
