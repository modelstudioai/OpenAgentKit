import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DebugSessionDetail, PlanResponse, ToolApprovalsResponse } from "@openagentkit/sdk/protocol";
import { KitError } from "@openagentkit/sdk/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/store/db.ts";
import { createTestApp as createApp } from "./helpers/http.ts";
import { employeeHeaders, routeTestConfig } from "./helpers/route-subject.ts";
import { createKitServices } from "./helpers/services.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	vi.restoreAllMocks();
	for (const close of cleanup.splice(0).reverse()) close();
});
const headers = {
	authorization: "Bearer debug-admin",
	"content-type": "application/json",
	"x-kit-protocol-version": "3.0.0",
};
const other = { ...headers, authorization: "Bearer other-admin" };
const retired = { ...headers, authorization: "Bearer retired" };

async function setup() {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-debug-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const config = routeTestConfig({
		KIT_GATEWAY: "mock",
		KIT_DATA_DIR: dataDir,
		FIXTURE_MACHINE: "debug-admin",
		FIXTURE_MACHINES: "other-admin:admin,retired:auditor",
		KIT_RATE_LIMIT_RPS: "0",
		KIT_MONGODB_URL: "off",
	});
	const db = await openDatabase(dataDir);
	cleanup.push(() => db.close());
	const services = createKitServices(config, db);
	const resolve = vi.spyOn(services.gateway, "listRemoteAgents");
	const app = createApp(services);
	const createPath = "/api/admin/debug/sessions";
	async function create(body: unknown = {}) {
		const response = await app.request(createPath, {
			method: "POST",
			headers,
			body: JSON.stringify({ remote_agent_id: "agent_mock_assistant", ...(body as Record<string, unknown>) }),
		});
		expect(response.status, await response.clone().text()).toBe(201);
		return ((await response.json()) as { data: DebugSessionDetail }).data;
	}
	return { app, services, db, config, dataDir, createPath, create, resolve };
}

async function upload(
	app: Awaited<ReturnType<typeof setup>>["app"],
	path = "/api/admin/debug/files",
	customHeaders: Record<string, string> = { authorization: headers.authorization },
) {
	const body = new FormData();
	body.append("file", new Blob(["private debug input"], { type: "text/plain" }), "debug.txt");
	const response = await app.request(path, { method: "POST", headers: customHeaders, body });
	expect(response.status).toBe(201);
	return ((await response.json()) as { data: { file_id: string; filename: string; size: number } }).data;
}

async function readUntilReady(response: Response) {
	const reader = response.body!.getReader();
	let text = "";
	while (!text.includes("event: ready")) {
		const next = await reader.read();
		if (next.done) throw new Error("stream ended before ready");
		text += new TextDecoder().decode(next.value);
	}
	await reader.cancel();
	return text;
}

describe("管理员调试合同", () => {
	it.each(["steer", "next_turn"])("调试接口明确拒绝 %s，不能降级为普通发送", async (delivery) => {
		const { app, services, create } = await setup();
		const session = await create();
		const send = vi.spyOn(services.gateway, "sendMessage");
		const response = await app.request(`/api/admin/debug/sessions/${session.session_id}/messages`, {
			method: "POST",
			headers,
			body: JSON.stringify({ text: "补充", delivery }),
		});
		expect(response.status).toBe(400);
		expect(send).not.toHaveBeenCalled();
	});
	it("调试消息也复核自动写入目标，不能静默丢弃限制后发送", async () => {
		const { app, services, create } = await setup();
		const session = await create();
		const send = vi.spyOn(services.gateway, "sendMessage");
		const response = await app.request(`/api/admin/debug/sessions/${session.session_id}/messages`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				text: "把 notes.md 改成今天的日期。",
				write_target: { location: "confirm", source: "inferred" },
			}),
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: { code: "invalid_request", message: expect.stringContaining("选择") },
		});
		expect(send).not.toHaveBeenCalled();
	});
	it("从已发布目标建会话，消息/审批复用运行时且不产生 Catalog 或员工 Credits", async () => {
		const { app, create, services, db, resolve } = await setup();
		const session = await create({ title: "调试" });
		expect(resolve).toHaveBeenCalled();
		expect(session).toMatchObject({
			remote_agent_id: "agent_mock_assistant",
			title: "调试",
		});
		expect(session).not.toHaveProperty("agent_slug");
		const path = `/api/admin/debug/sessions/${session.session_id}`;
		expect((await app.request(path, { headers })).status).toBe(200);
		expect(
			(
				await app.request(`${path}/messages`, {
					method: "POST",
					headers,
					body: JSON.stringify({ text: "approval thread" }),
				})
			).status,
		).toBe(202);
		const approvals = (
			(await (await app.request(`${path}/tool-approvals`, { headers })).json()) as { data: ToolApprovalsResponse }
		).data;
		expect(approvals.requires_action).toBe(true);
		expect(
			(await app.request(`${path}/messages`, { method: "POST", headers, body: JSON.stringify({ text: "pending" }) }))
				.status,
		).toBe(409);
		const decision = { batch_id: approvals.batch_id, call_id: "call_read", result: "allow" };
		expect(
			(await app.request(`${path}/tool-approvals`, { method: "POST", headers, body: JSON.stringify(decision) })).status,
		).toBe(202);
		expect(
			(await app.request(`${path}/tool-approvals`, { method: "POST", headers, body: JSON.stringify(decision) })).status,
		).toBe(409);
		expect((await app.request(`${path}/interrupt`, { method: "POST", headers })).status).toBe(200);
		expect(await services.catalog.all()).toHaveLength(0);
		expect(db.prepare("SELECT count(*) AS count FROM usage_turns").get()?.count).toBe(0);
		expect(db.prepare("SELECT purpose, agent_slug FROM kit_sessions").get()).toEqual({
			purpose: "admin_debug",
			agent_slug: null,
		});
		expect(await services.audit.list()).toEqual([]);
	});

	it("未发布拒绝且不创建 Provider Session；角色与跨管理员/跨用途隔离验证已存在资源", async () => {
		const { app, create, createPath, resolve, services } = await setup();
		const identity = (
			(await (await app.request("/api/admin/identity", { headers })).json()) as {
				data: { subject: string; role: string };
			}
		).data;
		expect(identity.role).toBe("admin");
		expect((await app.request("/api/admin/identity", { headers: retired })).status).toBe(403);
		const session = await create();
		const path = `/api/admin/debug/sessions/${session.session_id}`;
		expect((await app.request(path, { headers })).status).toBe(200);
		expect((await app.request(path, { headers: other })).status).toBe(404);
		expect(
			(
				await app.request(`${path}/messages`, {
					method: "POST",
					headers: other,
					body: JSON.stringify({ text: "other" }),
				})
			).status,
		).toBe(404);
		expect((await app.request(createPath, { method: "POST", headers: retired, body: "{}" })).status).toBe(403);
		// 相同 subject 的员工身份也不能访问调试域，不能靠管理员前缀作为隔离。
		const employee = { ...employeeHeaders(identity.subject), "x-kit-protocol-version": "3.0.0" };
		expect((await app.request(`/api/kit/sessions/${session.session_id}`, { headers: employee })).status).toBe(404);
		expect((await app.request(`/api/kit/sessions/${session.session_id}/stream`, { headers: employee })).status).toBe(
			404,
		);
		expect(
			((await (await app.request("/api/kit/sessions", { headers: employee })).json()) as { data: unknown[] }).data,
		).toEqual([]);
		const createRemote = vi.spyOn(services.gateway, "createSession");
		resolve.mockRejectedValueOnce(new KitError("conflict", "请先发布 Agent"));
		expect(
			(
				await app.request(createPath, {
					method: "POST",
					headers,
					body: JSON.stringify({ remote_agent_id: "agent_mock_assistant" }),
				})
			).status,
		).toBe(409);
		expect(createRemote).not.toHaveBeenCalled();
	});

	it("调试历史分页独立，SSE 就绪和游标失效都不读取历史", async () => {
		const { app, create, services } = await setup();
		const session = await create();
		const path = `/api/admin/debug/sessions/${session.session_id}`;
		expect((await app.request(`${path}/stream`, { headers: { authorization: headers.authorization } })).status).toBe(
			409,
		);
		expect(
			(await app.request(`${path}/stream`, { headers: { ...headers, "x-kit-protocol-version": "2.0.0" } })).status,
		).toBe(409);
		expect(
			(
				await app.request(`${path}/messages`, {
					method: "POST",
					headers: { authorization: headers.authorization, "content-type": "application/json" },
					body: JSON.stringify({ text: "hello" }),
				})
			).status,
		).toBe(409);
		expect(
			(
				await app.request(`${path}/messages`, {
					method: "POST",
					headers,
					body: JSON.stringify({ text: "approval" }),
				})
			).status,
		).toBe(202);
		await vi.waitFor(async () => expect((await services.gateway.getSession(session.session_id))?.status).toBe("idle"));
		const send = vi.spyOn(services.gateway, "sendMessage");
		const list = vi.spyOn(services.gateway, "listEvents");
		const first = await readUntilReady(await app.request(`${path}/stream`, { headers }));
		expect(first).toContain("event: ready");
		expect(first).not.toContain("event: event");
		const cursor = "expired:1";
		const resumed = await readUntilReady(
			await app.request(`${path}/stream?after=${encodeURIComponent(cursor)}`, { headers }),
		);
		expect(resumed).toContain("event: reset");
		expect(resumed).toContain("event: ready");
		expect(resumed).toContain(`"after":"${cursor}"`);
		expect(resumed).not.toContain("event: event");
		expect(send).not.toHaveBeenCalled();
		expect(list).not.toHaveBeenCalled();
		const history = await app.request(`${path}/events`, { headers });
		expect(history.status).toBe(200);
		expect(await history.text()).toContain("approval");
		expect(await services.audit.list()).toEqual([]);
	});

	it("上传、挂载与交付下载都按用途及管理员主体隔离，中途附件拒绝", async () => {
		const { app, create, services, db } = await setup();
		const identity = (
			(await (await app.request("/api/admin/identity", { headers })).json()) as { data: { subject: string } }
		).data;
		const own = await upload(app);
		expect((await app.request(`/api/admin/debug/files/${own.file_id}/download`, { headers })).status).toBe(200);
		expect((await app.request(`/api/admin/debug/files/${own.file_id}/download`, { headers: other })).status).toBe(404);
		const debugSubjectHeaders = employeeHeaders(identity.subject);
		expect((await app.request(`/api/kit/files/${own.file_id}/download`, { headers: debugSubjectHeaders })).status).toBe(
			404,
		);
		const employeeUpload = await upload(app, "/api/kit/files", debugSubjectHeaders);
		expect((await app.request(`/api/admin/debug/files/${employeeUpload.file_id}/download`, { headers })).status).toBe(
			404,
		);
		const session = await create({ files: [own] });
		expect(session.files?.[0]?.file_id).toBe(own.file_id);
		expect((await services.gateway.getSession(session.session_id))?.files?.[0]?.file_id).toBe(own.file_id);
		const path = `/api/admin/debug/sessions/${session.session_id}`;
		expect(
			(
				await app.request(`${path}/messages`, {
					method: "POST",
					headers,
					body: JSON.stringify({ text: "attachment", attachments: [own] }),
				})
			).status,
		).toBe(400);
		await expect(services.files.requireUploads(identity.subject, [employeeUpload], "admin_debug")).rejects.toThrow();
		await expect(
			services.debug.createTemplate(identity.subject, {
				remote_agent_id: "agent_mock_assistant",
				files: [employeeUpload],
			}),
		).resolves.toMatchObject({ files: [expect.objectContaining({ file_id: employeeUpload.file_id })] });
		const artifact = await services.gateway.uploadFile({
			filename: "result.txt",
			bytes: new TextEncoder().encode("result"),
		});
		vi.spyOn(services.gateway, "listEvents").mockResolvedValue({
			events: [{ event_id: "output", type: "message", metadata: { artifacts: [artifact] } }],
			next_page_token: null,
		});
		const url = `/api/admin/debug/files/${artifact.file_id}/download?session_id=${session.session_id}`;
		expect((await app.request(url, { headers })).status).toBe(200);
		expect((await app.request(url, { headers: other })).status).toBe(404);
		expect(
			(
				await app.request(`/api/kit/files/${artifact.file_id}/download?session_id=${session.session_id}`, {
					headers: debugSubjectHeaders,
				})
			).status,
		).toBe(404);
		expect(db.prepare("SELECT purpose FROM kit_uploaded_files WHERE file_id = ?").get(own.file_id)?.purpose).toBe(
			"admin_debug",
		);
		expect(await services.audit.list()).toEqual([]);
	});

	it("删除必须先确认，令牌绑定实际调试会话，不可用于另一会话", async () => {
		const { app, create, services } = await setup();
		const one = await create();
		const two = await create();
		const path = `/api/admin/debug/sessions/${one.session_id}`;
		expect((await app.request(path, { headers })).status).toBe(200);
		expect((await app.request(path, { method: "DELETE", headers, body: "{}" })).status).toBe(400);
		expect(
			(
				await app.request(path, {
					method: "DELETE",
					headers,
					body: JSON.stringify({ plan_id: "missing", confirm_token: "forged" }),
				})
			).status,
		).toBe(428);
		const plan = (
			(await (
				await app.request(`${path}/plan`, { method: "POST", headers, body: JSON.stringify({ action: "delete" }) })
			).json()) as { data: PlanResponse }
		).data;
		expect(plan.diff[0]?.resource).toBe(`session:${one.session_id}`);
		const body = JSON.stringify({ plan_id: plan.plan_id, confirm_token: plan.confirm_token });
		expect(
			(await app.request(`/api/admin/debug/sessions/${two.session_id}`, { method: "DELETE", headers, body })).status,
		).toBe(428);
		expect((await app.request(path, { method: "DELETE", headers, body })).status).toBe(200);
		expect(await services.gateway.getSession(one.session_id)).toBeNull();
		expect((await app.request(path, { headers })).status).toBe(404);
		expect((await app.request(`/api/admin/debug/sessions/${two.session_id}`, { headers })).status).toBe(200);
		expect(await services.audit.list()).toEqual([]);
	});

	it("远端删除成功但封印失败时，再次确认不再 DELETE，只补本地清理", async () => {
		const { app, create, services } = await setup();
		const session = await create();
		const path = `/api/admin/debug/sessions/${session.session_id}`;
		const planDelete = async () =>
			(
				(await (
					await app.request(`${path}/plan`, { method: "POST", headers, body: JSON.stringify({ action: "delete" }) })
				).json()) as { data: PlanResponse }
			).data;
		let seals = 0;
		const original = services.sessionMessageSync.messages.deleteSession.bind(services.sessionMessageSync.messages);
		vi.spyOn(services.sessionMessageSync.messages, "deleteSession").mockImplementation(async (sessionId: string) => {
			seals += 1;
			if (seals === 1) throw new Error("seal failed");
			await original(sessionId);
		});
		const remove = vi.spyOn(services.gateway, "deleteSession");
		const first = await planDelete();
		expect(
			(
				await app.request(path, {
					method: "DELETE",
					headers,
					body: JSON.stringify({ plan_id: first.plan_id, confirm_token: first.confirm_token }),
				})
			).status,
		).toBeGreaterThanOrEqual(400);
		expect(remove).toHaveBeenCalledTimes(1);
		expect((await app.request(path, { headers })).status).toBe(200);
		const second = await planDelete();
		expect(
			(
				await app.request(path, {
					method: "DELETE",
					headers,
					body: JSON.stringify({ plan_id: second.plan_id, confirm_token: second.confirm_token }),
				})
			).status,
		).toBe(200);
		expect(remove).toHaveBeenCalledTimes(1);
		expect(seals).toBe(2);
		expect(await services.gateway.getSession(session.session_id)).toBeNull();
		expect((await app.request(path, { headers })).status).toBe(404);
	});
});
