import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	type AgentAccessChange,
	type AgentAccessDetails,
	type AgentSummary,
	createSseParser,
	type PlanResponse,
	PROTOCOL_VERSION,
	PROTOCOL_VERSION_HEADER,
	type RawSseMessage,
	type SessionDetail,
	type SessionPage,
} from "@openagentkit/sdk/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { KitMembersEntity } from "../src/entity/tables/kit-members.entity.ts";
import { openDatabase } from "../src/store/db.ts";
import { createSqliteDatabase } from "../src/store/sqlite.ts";
import { testConfig } from "./helpers/config.ts";
import { readLogin, testHeaders } from "./helpers/cookie.ts";
import { restoreSqliteVersion } from "./helpers/historical-sqlite.ts";
import { createTestApp } from "./helpers/http.ts";
import { createKitServices } from "./helpers/services.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	for (const close of cleanup.splice(0).reverse()) await close();
});

const admin = "access-admin";
const password = "Permission-test!2026";
const createSessionPath = "/api/kit/sessions";
const sessionPath = (id: string) => `${createSessionPath}/${id}`;
const accessPath = (id: string) => `/api/admin/agent-access/${id}`;
const grant = (
	principal_type: "member" | "group",
	principal_id: string,
	permission: AgentAccessChange["permission"],
) => ({ principal_type, principal_id, permission });

async function data<T>(response: Response, status = 200): Promise<T> {
	const body = await response.json();
	expect(response.status, JSON.stringify(body)).toBe(status);
	return (body as { data: T }).data;
}

async function fixture(mode: "prepare" | "enforced" = "enforced") {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-agent-acl-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const db = await openDatabase(dataDir);
	const config = testConfig({
		KIT_GATEWAY: "mock",
		KIT_AGENT_ACCESS_MODE: mode,
		KIT_DATA_DIR: dataDir,
		FIXTURE_MACHINE: admin,
		KIT_RATE_LIMIT_RPS: "0",
	});
	const services = createKitServices(config, db);
	cleanup.push(() => services.close());
	const app = createTestApp(services);
	const request = (token: string, path: string, method = "GET", body?: unknown, signal?: AbortSignal) =>
		app.request(path, {
			method,
			signal,
			headers: {
				...testHeaders(token),
				[PROTOCOL_VERSION_HEADER]: PROTOCOL_VERSION,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	const employee = async (username: string) => {
		const { member } = await services.members.create(
			{ username, display_name: username, password_mode: "custom", password },
			admin,
		);
		const { credential: token } = await readLogin(
			await request("", "/api/kit/auth/login", "POST", { username, password }),
		);
		return {
			id: member.member_id,
			get: (path: string, signal?: AbortSignal) => request(token, path, "GET", undefined, signal),
			post: (path: string, body?: unknown) => request(token, path, "POST", body),
		};
	};
	const publish = async (slug: string, name = slug) => {
		const entry = await services.catalog.create({ slug, display_name: name, remote_agent_id: "agent_mock_assistant" });
		await services.catalog.setStatus(slug, "listed");
		return entry;
	};
	const patch = (entry: string, base_revision: number, changes: AgentAccessChange[]) =>
		request(admin, accessPath(entry), "PATCH", { base_revision, changes });
	return { db, services, employee, request, publish, patch };
}

it("目录和会话在分页前过滤，组 use 与个人 read 合并，退组后按本人只读", async () => {
	const { employee, services, publish, patch, request } = await fixture();
	const alice = await employee("alice-access");
	const bob = await employee("bob-access");
	const entry = await publish("readable", "Visible entry");
	const hidden = await publish("hidden", "Hidden entry");
	const group = await services.groups.create({ name: "Team" }, admin);
	await services.groups.updateGroupMembers(
		group.group_id,
		{ add_member_ids: [alice.id, bob.id], remove_member_ids: [] },
		admin,
	);
	expect(await data<AgentSummary[]>(await alice.get("/api/kit/agents"))).toEqual([]);
	expect((await alice.get(`/api/kit/agents/${hidden.slug}`)).status).toBe(404);
	expect((await alice.get("/api/admin/agent-access")).status).toBeGreaterThanOrEqual(400);
	expect((await alice.post(createSessionPath, { agent_slug: entry.slug })).status).toBe(404);
	const configured = await data<AgentAccessDetails>(
		await patch(entry.id, 0, [grant("member", alice.id, "read"), grant("group", group.group_id, "use")]),
	);
	expect(configured.access_revision).toBe(1);
	expect(configured.member_grants).toMatchObject([{ member_id: alice.id, permission: "read" }]);
	expect(configured.group_grants).toMatchObject([{ group_id: group.group_id, permission: "use" }]);
	const plaza = await alice.get("/api/kit/plaza");
	expect(plaza.headers.get("cache-control")).toBe("private, no-store");
	expect(await data(plaza)).toMatchObject({
		agents: [{ slug: entry.slug, permission: "use" }],
		popular: [entry.slug],
		categories: [{ id: "general", count: 1 }, { count: 0 }, { count: 0 }, { count: 0 }, { count: 0 }],
	});
	const session = await data<SessionDetail>(await alice.post(createSessionPath, { agent_slug: entry.slug }), 201);
	const path = sessionPath(session.session_id);
	expect((await bob.get(path)).status).toBe(404);
	expect((await bob.get(`${path}/events`)).status).toBe(404);
	await services.sessionIndex.create({
		sessionId: "hidden-newer",
		subjectId: alice.id,
		agentSlug: hidden.slug,
		catalogEntryId: hidden.id,
		title: "secret",
	});
	const page = await alice.get(`${createSessionPath}?limit=1`);
	expect((await page.json()) as SessionPage).toMatchObject({
		data: [{ session_id: session.session_id, permission: "use" }],
		next_page_token: null,
	});
	expect(await (await alice.get(`${createSessionPath}?q=secret`)).json()).toEqual({ data: [], next_page_token: null });
	await services.sessionIndex.create({
		sessionId: "visible-newer",
		subjectId: alice.id,
		agentSlug: entry.slug,
		catalogEntryId: entry.id,
	});
	const { next_page_token: token } = (await (await alice.get(`${createSessionPath}?limit=1`)).json()) as SessionPage;
	expect(token).toBeTruthy();
	await data(
		await request(admin, `/api/admin/groups/${group.group_id}/members`, "PATCH", {
			add_member_ids: [],
			remove_member_ids: [alice.id],
		}),
	);
	expect(await data(await alice.get(path))).toMatchObject({ permission: "read" });
	await expect(services.kitSessions.setTextSteer(alice.id, session.session_id, true)).rejects.toMatchObject({
		code: "forbidden",
	});
	expect((await alice.post(`${path}/skydive`, { op: "share_open" })).status).toBe(403);
	expect((await alice.post(createSessionPath, { agent_slug: entry.slug })).status).toBe(403);
	expect((await alice.post(`${path}/messages`, { text: "只读不发送" })).status).toBe(403);
	expect((await alice.post(`${path}/interrupt`)).status).toBe(403);
	expect((await alice.post(`${path}/tool-approvals`, { batch_id: "x", call_id: "y", result: "deny" })).status).toBe(
		403,
	);
	expect((await alice.get(`${path}/events`)).status).toBe(200);
	expect((await patch(entry.id, 0, [grant("member", alice.id, null)])).status).toBe(409);
	expect((await patch(entry.id, 1, [grant("member", alice.id, null)])).status).toBe(200);
	expect((await alice.get(path)).status).toBe(404);
	expect(
		await (await alice.get(`${createSessionPath}?limit=1&page_token=${encodeURIComponent(token!)}`)).json(),
	).toEqual({ data: [], next_page_token: null });
	expect(await data<string[]>(await alice.get("/api/kit/session-agents"))).toEqual([]);
});

it("管理员账号不能成为员工授权主体，并发更新仅能提交一个基线版本", async () => {
	const { db, employee, publish, patch, request } = await fixture();
	const alice = await employee("alice-version");
	const entry = await publish("versioned");
	const now = new Date().toISOString();
	await createSqliteDatabase(db).write((manager) =>
		manager.insert(KitMembersEntity, {
			member_id: "member_access_admin",
			type: "admin",
			username: "alice-version",
			display_name: "管理员",

			status: "active",
			created_at: now,
			updated_at: now,
		}),
	);
	const page = await request(admin, "/api/admin/agent-access?search=VERSIONED&limit=1");
	expect(await page.json()).toMatchObject({ data: [{ catalog_entry_id: entry.id }], mode: "enforced", total: 1 });
	expect(
		(await patch(entry.id, 0, [grant("member", alice.id, "read"), grant("member", "member_access_admin", "use")]))
			.status,
	).toBe(404);
	expect(await data(await request(admin, accessPath(entry.id)))).toMatchObject({
		access_revision: 0,
		member_grants: [],
	});
	const responses = await Promise.all([
		patch(entry.id, 0, [grant("member", alice.id, "read")]),
		patch(entry.id, 0, [grant("member", alice.id, "use")]),
	]);
	expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
	const audit = await request(admin, "/api/admin/audit");
	expect(await audit.json()).toMatchObject({ data: [{ action: "agent_access.update", target: entry.id }] });
});

it("旧空绑定只读，原条目软删后有权回看且同名重建不继承授权", async () => {
	const { employee, services, publish, patch } = await fixture();
	const alice = await employee("alice-legacy");
	const bob = await employee("bob-legacy");
	const entry = await publish("same-slug");
	await data(await patch(entry.id, 0, [grant("member", alice.id, "use")]));
	const linked = await data<SessionDetail>(await alice.post(createSessionPath, { agent_slug: entry.slug }), 201);
	const legacy = await services.sessions.create({
		subjectId: alice.id,
		agentSlug: entry.slug,
		remoteAgentId: entry.remote_agent_id,
	});
	const path = sessionPath(legacy.session_id);
	expect(await data(await alice.get(path))).toMatchObject({ permission: "read", history_only: true });
	expect((await alice.get(`${path}/events`)).status).toBe(200);
	expect((await alice.get(`${path}/threads`)).status).toBe(200);
	expect((await alice.get(`${path}/stream`)).status).toBe(403);
	expect((await alice.post(`${path}/messages`, { text: "仅可回看" })).status).toBe(403);
	expect((await bob.get(path)).status).toBe(404);

	const artifact = await services.gateway.uploadFile({
		filename: "output.txt",
		bytes: new TextEncoder().encode("output"),
	});
	vi.spyOn(services.gateway, "listSessionFiles").mockResolvedValue([
		{ file_id: artifact.file_id, filename: "output.txt" },
	]);
	const download = (sid: string) => `/api/kit/files/${artifact.file_id}/download?session_id=${sid}`;
	expect(await (await alice.get(download(legacy.session_id))).text()).toBe("output");
	expect((await bob.get(download(legacy.session_id))).status).toBe(404);

	await services.catalog.markDeleted(entry.id);
	const replacement = await publish(entry.slug);
	expect(replacement.id).not.toBe(entry.id);
	const linkedPath = sessionPath(linked.session_id);
	expect((await alice.get(`/api/kit/agents/${replacement.slug}`)).status).toBe(404);
	expect(await data(await alice.get(linkedPath))).toMatchObject({ permission: "read", history_only: true });
	expect((await alice.get(download(linked.session_id))).status).toBe(200);
	expect((await patch(entry.id, 1, [grant("member", bob.id, "read")])).status).toBe(409);
	await data(await patch(entry.id, 1, [grant("member", alice.id, null)]));
	expect((await alice.get(linkedPath)).status).toBe(404);
	expect((await alice.get(download(linked.session_id))).status).toBe(404);
	expect((await alice.get(download(legacy.session_id))).status).toBe(200);

	await data(await patch(replacement.id, 0, [grant("member", alice.id, "use")]));
	expect((await alice.get(linkedPath)).status).toBe(404);
	expect(
		await (await alice.get(`${createSessionPath}?agent_slug=${replacement.slug}&active_entry_only=true`)).json(),
	).toEqual({ data: [], next_page_token: null });
});

it("删除组清理授权与版本，打开的员工流收到 forbidden 并关闭", async () => {
	const { employee, services, publish, patch, request } = await fixture();
	const alice = await employee("alice-stream");
	const entry = await publish("live-access");
	const group = await services.groups.create({ name: "SSE group" }, admin);
	await services.groups.updateGroupMembers(
		group.group_id,
		{ add_member_ids: [alice.id], remove_member_ids: [] },
		admin,
	);
	await data(await patch(entry.id, 0, [grant("group", group.group_id, "use")]));
	const session = await data<SessionDetail>(await alice.post(createSessionPath, { agent_slug: entry.slug }), 201);
	const path = sessionPath(session.session_id);
	const abort = new AbortController();
	const response = await alice.get(`${path}/stream`, AbortSignal.any([abort.signal, AbortSignal.timeout(6_000)]));
	expect(response.status).toBe(200);
	const reader = response.body!.getReader();
	const frames: RawSseMessage[] = [];
	const parser = createSseParser((frame) => frames.push(frame));
	const decoder = new TextDecoder();
	try {
		while (!frames.some(({ event }) => event === "ready")) {
			const chunk = await reader.read();
			if (chunk.done) throw new Error("未收到 ready");
			parser.push(decoder.decode(chunk.value, { stream: true }));
		}
		const plan = await data<PlanResponse>(
			await request(admin, `/api/admin/groups/${group.group_id}/plan`, "POST", { action: "delete" }),
		);
		expect(plan.diff).toMatchObject([{}, { resource: `agent-access:${entry.id}` }]);
		await data(
			await request(admin, `/api/admin/groups/${group.group_id}`, "DELETE", {
				plan_id: plan.plan_id,
				confirm_token: plan.confirm_token,
			}),
		);
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			parser.push(decoder.decode(chunk.value, { stream: true }));
		}
		const failure = frames.findLast(({ event }) => event === "error");
		expect(failure).toBeDefined();
		expect(JSON.parse(failure!.data)).toMatchObject({ code: "forbidden", retryable: false });
		expect((await alice.get(path)).status).toBe(404);
		expect((await alice.get("/api/kit/auth/me")).status).toBe(200);
		expect(await data(await request(admin, accessPath(entry.id)))).toMatchObject({
			access_revision: 2,
			group_grants: [],
		});
	} finally {
		abort.abort();
		await reader.cancel().catch(() => undefined);
	}
});

it("已进入附件扫描的发送在挂载前复核撤权", async () => {
	const { employee, services, publish, patch } = await fixture();
	const alice = await employee("alice-pending");
	const entry = await publish("pending-access");
	await data(await patch(entry.id, 0, [grant("member", alice.id, "use")]));
	const session = await data<SessionDetail>(await alice.post(createSessionPath, { agent_slug: entry.slug }), 201);
	const file = await services.files.upload(alice.id, {
		filename: "queued.txt",
		bytes: new TextEncoder().encode("queued"),
	});
	let scanned!: () => void;
	let resume!: () => void;
	const entered = new Promise<void>((resolve) => {
		scanned = resolve;
	});
	const release = new Promise<void>((resolve) => {
		resume = resolve;
	});
	vi.spyOn(services.gateway, "fileStatus").mockImplementation(async () => {
		scanned();
		await release;
		return { available: true, status: "available" };
	});
	const mount = vi.spyOn(services.gateway, "mountSessionResource");
	const send = vi.spyOn(services.gateway, "sendMessage");
	const pending = alice.post(`${sessionPath(session.session_id)}/messages`, {
		text: "等待扫描的消息",
		attachments: [{ file_id: file.file_id, filename: file.filename }],
	});
	try {
		await entered;
		await data(await patch(entry.id, 1, [grant("member", alice.id, "read")]));
	} finally {
		resume();
	}
	expect((await pending).status).toBe(403);
	expect(mount).not.toHaveBeenCalled();
	expect(send).not.toHaveBeenCalled();
});

it.each([
	{ label: "新消息 ID", clientMessageId: "new-turn", turnsAfterRetry: 2 },
	{ label: "无消息 ID", clientMessageId: undefined, turnsAfterRetry: 2 },
	{ label: "已有 Turn 记录", clientMessageId: "previous-turn", turnsAfterRetry: 1 },
])("发送前权限复核拒绝时只回滚本次受理（$label）", async ({ clientMessageId, turnsAfterRetry }) => {
	const { employee, services, publish, patch } = await fixture();
	const alice = await employee("alice-dispatch");
	const entry = await publish("dispatch-access");
	await data(await patch(entry.id, 0, [grant("member", alice.id, "use")]));
	const session = await data<SessionDetail>(await alice.post(createSessionPath, { agent_slug: entry.slug }), 201);
	const path = `${sessionPath(session.session_id)}/messages`;
	await services.quota.chargeTurn({
		subjectId: alice.id,
		agentSlug: entry.slug,
		sessionId: session.session_id,
		clientMessageId: "previous-turn",
	});
	const reserveTurn = services.quota.reserveTurn.bind(services.quota);
	vi.spyOn(services.quota, "reserveTurn").mockImplementationOnce(async (input) => {
		const rollback = await reserveTurn(input);
		await services.adminAgentAccess.save(
			entry.id,
			{ base_revision: 1, changes: [grant("member", alice.id, "read")] },
			admin,
		);
		return rollback;
	});
	const send = vi.spyOn(services.gateway, "sendMessage");
	const message = { text: "已有会话继续发送", client_message_id: clientMessageId };
	const denied = await alice.post(path, message);
	expect(denied.status).toBe(403);
	expect(await denied.json()).toMatchObject({ error: { code: "forbidden" } });
	expect(send).not.toHaveBeenCalled();
	expect((await services.quota.stateFor(alice.id)).used).toBe(1);

	await data(await patch(entry.id, 2, [grant("member", alice.id, "use")]));
	expect(await data(await alice.post(path, message), 202)).toMatchObject({ accepted: true });
	expect(send).toHaveBeenCalledOnce();
	expect((await services.quota.stateFor(alice.id)).used).toBe(turnsAfterRetry);
});

it("准备模式可预配，SQLite 045 升级保留员工、组关系和会话绑定", async () => {
	const { employee, publish, patch } = await fixture("prepare");
	const alice = await employee("alice-prepare");
	const entry = await publish("preparing");
	expect((await alice.get(`/api/kit/agents/${entry.slug}`)).status).toBe(200);
	await data(await patch(entry.id, 0, [grant("member", alice.id, "read")]));
	expect((await alice.post(createSessionPath, { agent_slug: entry.slug })).status).toBe(201);

	const dataDir = mkdtempSync(join(tmpdir(), "kit-acl-045-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const before = new DatabaseSync(join(dataDir, "kit.sqlite"));
	try {
		restoreSqliteVersion(before, "045_member_account_types");
		before.exec(`
			INSERT INTO catalog_agents (id, slug, display_name, remote_agent_id, created_at, updated_at)
				VALUES ('entry-old', 'entry-old', 'Old entry', 'remote', '2026-12-01', '2026-12-01');
			INSERT INTO kit_members (member_id, username, display_name, auth_type, status, created_at, updated_at)
				VALUES ('employee-old', 'old', 'Old', 'oidc', 'active', '2026-12-01', '2026-12-01');
			INSERT INTO kit_groups (group_id, name, created_at, updated_at)
				VALUES ('group-old', 'Existing group', '2026-12-01', '2026-12-01');
			INSERT INTO kit_group_members VALUES ('group-old', 'employee-old');
			INSERT INTO kit_sessions (session_id, subject_id, agent_slug, catalog_entry_id, purpose, created_at)
				VALUES ('session-old', 'employee-old', 'entry-old', 'entry-old', 'experience', '2026-12-01');
		`);
	} finally {
		before.close();
	}
	const upgraded = await openDatabase(dataDir);
	cleanup.push(() => upgraded.close());
	expect(upgraded.prepare("SELECT access_revision FROM catalog_agents WHERE id = 'entry-old'").get()).toMatchObject({
		access_revision: 0,
	});
	expect(upgraded.prepare("SELECT * FROM kit_group_members").get()).toMatchObject({
		group_id: "group-old",
		member_id: "employee-old",
	});
	expect(
		upgraded.prepare("SELECT catalog_entry_id FROM kit_sessions WHERE session_id = 'session-old'").get(),
	).toMatchObject({ catalog_entry_id: "entry-old" });
	expect(upgraded.prepare("SELECT COUNT(*) AS total FROM kit_agent_member_grants").get()).toMatchObject({ total: 0 });
	expect(upgraded.prepare("SELECT COUNT(*) AS total FROM kit_agent_group_grants").get()).toMatchObject({ total: 0 });
});
