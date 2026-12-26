import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { loadDeviceModule } from "../src/module/device-host.ts";
import { openDatabase } from "../src/store/db.ts";
import { testConfig } from "./helpers/config.ts";
import { createTestApp as createApp } from "./helpers/http.ts";
import { createKitServices } from "./helpers/services.ts";

const rawKey = Buffer.from("session-message-secret");
const secret = `whsec_${rawKey.toString("base64")}`;
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) await close();
});

function sign(body: string, webhookId = `msg_${randomUUID()}`, secondsAgo = 0) {
	const timestamp = String(Math.floor(Date.now() / 1000) - secondsAgo);
	const digest = createHmac("sha256", rawKey).update(`${webhookId}.${timestamp}.${body}`).digest("base64");
	return {
		webhookId,
		headers: {
			"content-type": "application/json",
			"webhook-id": webhookId,
			"webhook-timestamp": timestamp,
			"webhook-signature": `v1,${digest}`,
		},
	};
}

async function setup(enabled: boolean, device = false) {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-webhook-"));
	const sqlite = await openDatabase(dataDir);
	const config = testConfig({
		KIT_GATEWAY: "mock",
		KIT_DATA_DIR: dataDir,
		KIT_MONGODB_URL: "off",
		...(device ? { KIT_DEVICE_WORKER_DIR: join(dataDir, "workers"), KIT_WEBHOOK_SIGNING_SECRET: secret } : {}),
		...(enabled
			? {
					KIT_SESSION_MESSAGE_SYNC_MODE: "webhook",
					KIT_WEBHOOK_PUBLIC_URL: "https://kit.example.com",
					KIT_WEBHOOK_SIGNING_SECRET: secret,
				}
			: {}),
	});
	// 正文库关闭，调度器 wake 不会消费任务，便于断言入队结果。
	const devices = config.deviceWorker ? (await loadDeviceModule()).openDevices(config.deviceWorker) : undefined;
	const services = createKitServices(config, sqlite, { devices });
	cleanup.push(async () => {
		await services.close();
		rmSync(dataDir, { recursive: true, force: true });
	});
	return { app: createApp(services), sqlite, services, queueFile: join(dataDir, "workers", "device-queue.sqlite") };
}

function inspectQueue(file: string) {
	const queue = new DatabaseSync(file, { readOnly: true });
	cleanup.push(() => queue.close());
	return queue;
}

describe("百炼回调", () => {
	it("未配置时返回 404，创建应用不会启动调度", async () => {
		const { app } = await setup(false);
		await expect(app.request("/api/kit/webhooks/bailian", { method: "POST", body: "{}" })).resolves.toMatchObject({
			status: 404,
		});
	});

	it("终态通知入队，删除通知只确认，签名不对拒绝", async () => {
		const { app, sqlite, services } = await setup(true);
		expect(services).not.toHaveProperty("deviceDispatch");
		const terminal = JSON.stringify({ type: "session.status_idled", data: { id: "sess_1" } });
		const signed = sign(terminal);
		const accepted = await app.request("/api/kit/webhooks/bailian", {
			method: "POST",
			headers: signed.headers,
			body: terminal,
		});
		expect(accepted.status).toBe(200);
		expect(
			sqlite.prepare("SELECT status FROM kit_session_message_jobs WHERE webhook_id = ?").get(signed.webhookId),
		).toEqual({
			status: "queued",
		});

		const deleted = JSON.stringify({ type: "session.deleted", data: { id: "sess_1" } });
		const deletedSign = sign(deleted);
		const ignored = await app.request("/api/kit/webhooks/bailian", {
			method: "POST",
			headers: deletedSign.headers,
			body: deleted,
		});
		expect(ignored.status).toBe(200);
		expect(
			sqlite.prepare("SELECT job_id FROM kit_session_message_jobs WHERE webhook_id = ?").get(deletedSign.webhookId),
		).toBeUndefined();

		const rejected = await app.request("/api/kit/webhooks/bailian", {
			method: "POST",
			headers: { ...signed.headers, "webhook-signature": "v1,bad" },
			body: terminal,
		});
		expect(rejected.status).toBe(401);

		const official = JSON.stringify({
			id: "legacy-envelope-id",
			type: "event",
			data: { type: "session.status_idled", id: "sess_official" },
		});
		const officialSign = sign(official);
		const officialAccepted = await app.request("/api/kit/webhooks/bailian", {
			method: "POST",
			headers: officialSign.headers,
			body: official,
		});
		expect(officialAccepted.status).toBe(200);
		expect(
			sqlite
				.prepare("SELECT session_id, trigger_type FROM kit_session_message_jobs WHERE webhook_id = ?")
				.get(officialSign.webhookId),
		).toEqual({ session_id: "sess_official", trigger_type: "session.status_idled" });
	});

	it("设备回调可独立启用，同一通知去重，仅保留身份且不会按回调正文直接创建作业", async () => {
		const { app, sqlite, queueFile } = await setup(false, true);
		const queue = inspectQueue(queueFile);
		const endpoint = "/api/kit/webhooks/bailian";
		const id = `evt_${randomUUID()}`;
		const marker = `private-synthetic-${randomUUID()}`;
		const body = JSON.stringify({
			type: "event",
			id,
			data: {
				type: "session.status_idled",
				id: "sess_demo",
				status: "idle",
				pending_function_call_ids: ["forged"],
				objective: marker,
			},
		});
		const signed = sign(body, id);
		const send = (value: string, headers = signed.headers) =>
			app.request(endpoint, { method: "POST", headers, body: value });
		expect((await send(body, sign(body, id, 360).headers)).status).toBe(401);
		expect((await send(`${body} `)).status).toBe(401);
		expect((await send(body, sign(body).headers)).status).toBe(400);
		expect(queue.prepare("SELECT * FROM notifications").all()).toEqual([]);
		const first = await send(body);
		expect(first.status).toBe(200);
		expect(await first.json()).toEqual({ ok: true });
		expect((await send(body)).status).toBe(200);
		const changed = body.replace("sess_demo", "other_session");
		expect((await send(changed, sign(changed, id).headers)).status).toBe(409);
		const ignoredId = `evt_${randomUUID()}`;
		const ignored = body.replace("session.status_idled", "session.deleted").replace(id, ignoredId);
		expect((await send(ignored, sign(ignored, ignoredId).headers)).status).toBe(200);
		expect(queue.prepare("SELECT eventId,sessionId FROM notifications").all()).toEqual([
			{ eventId: id, sessionId: "sess_demo" },
		]);
		expect(queue.prepare("SELECT * FROM jobs").all()).toEqual([]);
		expect(queue.prepare("SELECT * FROM turns").all()).toEqual([]);
		expect(sqlite.prepare("SELECT webhook_id FROM kit_session_message_jobs").all()).toEqual([]);
		expect(readFileSync(queueFile).includes(marker)).toBe(false);
	});

	it("两个消费者同时开启，旧信封用签名请求头编号分别入队", async () => {
		const { app, sqlite, queueFile } = await setup(true, true);
		const queue = inspectQueue(queueFile);
		const body = JSON.stringify({ type: "session.thread_idled", data: { id: "sess_thread" } });
		const signed = sign(body);
		const send = () => app.request("/api/kit/webhooks/bailian", { method: "POST", body, headers: signed.headers });
		expect((await send()).status).toBe(200);
		expect((await send()).status).toBe(200);
		expect(queue.prepare("SELECT eventId,sessionId FROM notifications").all()).toEqual([
			{ eventId: signed.webhookId, sessionId: "sess_thread" },
		]);
		expect(sqlite.prepare("SELECT webhook_id,session_id FROM kit_session_message_jobs").all()).toEqual([
			{ webhook_id: signed.webhookId, session_id: "sess_thread" },
		]);
	});

	it("缺省是 stream，只填回调公网地址时忽略该地址", () => {
		const dataDir = mkdtempSync(join(tmpdir(), "kit-webhook-config-"));
		cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
		const config = testConfig({
			KIT_GATEWAY: "mock",
			KIT_DATA_DIR: dataDir,
			KIT_WEBHOOK_PUBLIC_URL: "https://kit.example.com",
		});
		expect(config.sessionMessageSyncMode).toBe("stream");
		expect(config.sessionMessageSync).toBe(false);
		expect(config.webhookPublicUrl).toBeUndefined();
	});

	it("未知模式拒绝启动，webhook 模式缺少公网地址也拒绝启动", () => {
		const dataDir = mkdtempSync(join(tmpdir(), "kit-webhook-config-"));
		cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
		expect(() =>
			testConfig({
				KIT_GATEWAY: "mock",
				KIT_DATA_DIR: dataDir,
				KIT_SESSION_MESSAGE_SYNC_MODE: "poll",
			}),
		).toThrow(/stream 或 webhook/);
		expect(() =>
			testConfig({
				KIT_GATEWAY: "mock",
				KIT_DATA_DIR: dataDir,
				KIT_SESSION_MESSAGE_SYNC_MODE: "webhook",
			}),
		).toThrow(/KIT_WEBHOOK_PUBLIC_URL/);
	});

	it("只填签名密钥时不打开回调", () => {
		const dataDir = mkdtempSync(join(tmpdir(), "kit-webhook-config-"));
		cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
		expect(
			testConfig({
				KIT_GATEWAY: "mock",
				KIT_DATA_DIR: dataDir,
				KIT_WEBHOOK_SIGNING_SECRET: secret,
			}).sessionMessageSync,
		).toBe(false);
	});
});
