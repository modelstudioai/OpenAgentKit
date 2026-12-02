import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CatalogAgentViewSchema } from "@openagentkit/sdk/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { createKitServices } from "../src/services/index.ts";
import { openDatabase } from "../src/store/db.ts";
import { createSessionIndex } from "../src/store/sessions.ts";
import { createSqliteDatabase } from "../src/store/sqlite.ts";
import { testConfig } from "./helpers/config.ts";

const close: (() => void)[] = [];
afterEach(() => {
	for (const fn of close.splice(0).reverse()) fn();
});

function setupDb() {
	const directory = mkdtempSync(join(tmpdir(), "kit-index-list-"));
	close.push(() => rmSync(directory, { recursive: true, force: true }));
	const db = openDatabase(directory);
	close.push(() => db.close());
	return db;
}

function stamp(db: ReturnType<typeof openDatabase>, sessionId: string, createdAt: string, lastEventAt: string | null) {
	db.prepare("UPDATE kit_sessions SET created_at = ?, last_event_at = ? WHERE session_id = ?").run(
		createdAt,
		lastEventAt,
		sessionId,
	);
}

const T = {
	s1: { created: "2026-01-01T00:00:00.000Z", event: "2026-03-05T00:00:00.000Z" },
	s2: { created: "2026-01-10T00:00:00.000Z", event: "2026-03-02T00:00:00.000Z" },
	s3: { created: "2026-02-01T00:00:00.000Z", event: "2026-01-15T00:00:00.000Z" },
	s4: { created: "2026-02-15T00:00:00.000Z", event: null },
};

/** 列表读取是侧栏「最近/智能体分组」的数据源：排序与单页上限在这里锁定。 */
describe("会话索引列表", () => {
	it("先查本人完整智能体目录，再按组分页；归档在截取前排除，游标绑定身份和筛选", async () => {
		const db = setupDb();
		const index = createSessionIndex(createSqliteDatabase(db));
		const assistant = { subjectId: "owner", agentSlug: "assistant", catalogEntryId: "cat-assistant" };
		for (let i = 0; i < 205; i++) {
			const sessionId = `a-${String(i).padStart(3, "0")}`;
			await index.create({ sessionId, ...assistant });
			stamp(db, sessionId, "2026-01-01T00:00:00.000Z", null);
			await index.create({ sessionId: `archived-${i}`, ...assistant });
			await index.setStatus(`archived-${i}`, "archived");
		}
		await index.create({
			sessionId: "writer-old",
			subjectId: "owner",
			agentSlug: "writer",
			catalogEntryId: "cat-writer",
		});
		await index.create({
			sessionId: "foreign",
			subjectId: "another",
			agentSlug: "private-agent",
			catalogEntryId: "cat-private-agent",
		});
		await index.create({
			sessionId: "debug",
			subjectId: "owner",
			purpose: "admin_debug",
			debug: { project_name: "p", agent_key: "a", remote_agent_id: "r" },
		});
		// 会话分组校验会话绑定的目录行。
		const insertEntry = (slug: string) =>
			db
				.prepare(
					"INSERT INTO catalog_agents (id, slug, display_name, remote_agent_id, created_at, updated_at) VALUES (?, ?, ?, 'agent-a', ?, ?)",
				)
				.run(`cat-${slug}`, slug, slug, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
		insertEntry("assistant");
		insertEntry("writer");
		insertEntry("private-agent");
		insertEntry("archived-agent");
		await index.create({
			sessionId: "only-archived",
			subjectId: "owner",
			agentSlug: "archived-agent",
			catalogEntryId: "cat-archived-agent",
		});
		await index.setStatus("only-archived", "archived");
		expect(new Set(await index.listAgentsForSubject("owner"))).toEqual(new Set(["assistant", "writer"]));
		expect(await index.listAgentsForSubject("another")).toEqual(["private-agent"]);
		const query = { agentSlug: "assistant", activeEntryOnly: true, limit: 200, includeArchived: false };
		const first = await index.pageForSubject("owner", query);
		expect(first.data).toHaveLength(200);
		expect(first.data.every((row) => row.status !== "archived")).toBe(true);
		expect(first.next_page_token).not.toBeNull();
		const second = await index.pageForSubject("owner", { ...query, pageToken: first.next_page_token as string });
		expect(second.data).toHaveLength(5);
		expect(second.next_page_token).toBeNull();
		expect(new Set([...first.data, ...second.data].map((row) => row.session_id)).size).toBe(205);
		expect(
			(await index.pageForSubject("owner", { agentSlug: "writer", includeArchived: false })).data.map(
				(row) => row.session_id,
			),
		).toEqual(["writer-old"]);
		for (const [subject, options] of [
			["another", query],
			["owner", { ...query, agentSlug: "writer" }],
			["owner", { ...query, includeArchived: true }],
			["owner", { ...query, activeEntryOnly: false }],
		] as const)
			await expect(
				index.pageForSubject(subject, { ...options, pageToken: first.next_page_token as string }),
			).rejects.toThrow("游标无效");
		await expect(index.pageForSubject("owner", { pageToken: "invalid" })).rejects.toThrow("游标无效");
	});

	it("同 slug 重建后，分组和游标跟随新条目，历史会话仍可从列表和搜索读取", async () => {
		const db = setupDb();
		const index = createSessionIndex(createSqliteDatabase(db));
		const now = new Date().toISOString();
		const insertEntry = (id: string, slug: string) =>
			db
				.prepare(
					"INSERT INTO catalog_agents (id, slug, display_name, remote_agent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
				)
				.run(id, slug, slug, "agent-a", now, now);
		insertEntry("cat-del", "deleted-agent");
		insertEntry("cat-live", "live-agent");
		const old = { subjectId: "owner", agentSlug: "deleted-agent", catalogEntryId: "cat-del" };
		await index.create({ ...old, sessionId: "s-deleted", title: "历史标题" });
		await index.create({ ...old, sessionId: "s-another-deleted" });
		await index.create({
			sessionId: "s-live",
			subjectId: "owner",
			agentSlug: "live-agent",
			catalogEntryId: "cat-live",
		});
		await index.create({ sessionId: "s-legacy", subjectId: "owner", agentSlug: "deleted-agent" });
		expect(new Set(await index.listAgentsForSubject("owner"))).toEqual(new Set(["deleted-agent", "live-agent"]));
		const query = { agentSlug: "deleted-agent", activeEntryOnly: true, includeArchived: false, limit: 1 };
		const first = await index.pageForSubject("owner", query);
		expect(first.next_page_token).toBeTruthy();
		db.prepare("UPDATE catalog_agents SET deleted_at = ? WHERE id = ?").run(now, "cat-del");
		insertEntry("cat-new", "deleted-agent");
		expect(await index.listAgentsForSubject("owner")).toEqual(["live-agent"]);
		expect((await index.pageForSubject("owner", query)).data).toEqual([]);
		await index.create({ ...old, sessionId: "s-new", catalogEntryId: "cat-new" });
		expect(new Set(await index.listAgentsForSubject("owner"))).toEqual(new Set(["deleted-agent", "live-agent"]));
		expect(await index.pageForSubject("owner", query)).toMatchObject({
			data: [{ session_id: "s-new" }],
			next_page_token: null,
		});
		await expect(index.pageForSubject("owner", { ...query, pageToken: first.next_page_token! })).rejects.toThrow(
			"游标无效",
		);
		const history = await index.pageForSubject("owner", { agentSlug: "deleted-agent" });
		expect(history.data.map((row) => row.session_id).sort()).toEqual([
			"s-another-deleted",
			"s-deleted",
			"s-legacy",
			"s-new",
		]);
		expect((await index.pageForSubject("owner", { q: "历史标题" })).data).toMatchObject([{ session_id: "s-deleted" }]);
	});

	it("按最近活动排序：last_event_at 优先，缺失时回落 created_at", async () => {
		const db = setupDb();
		const index = createSessionIndex(createSqliteDatabase(db));
		// 打乱创建顺序，证明结果只由活动时间决定
		for (const id of ["s3", "s1", "s4", "s2"])
			await index.create({ sessionId: id, subjectId: "user-1", agentSlug: "assistant" });
		for (const [id, value] of Object.entries(T)) stamp(db, id, value.created, value.event);
		expect((await index.listForSubject("user-1")).map((row) => row.session_id)).toEqual(["s1", "s2", "s4", "s3"]);
	});

	it("点开回看不改排序：状态回落不推进 last_event_at，发消息才推进", async () => {
		const db = setupDb();
		const index = createSessionIndex(createSqliteDatabase(db));
		await index.create({ sessionId: "s1", subjectId: "user-1", agentSlug: "assistant" });
		await index.create({ sessionId: "s2", subjectId: "user-1", agentSlug: "assistant" });
		stamp(db, "s1", "2026-01-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z");
		stamp(db, "s2", "2026-01-01T00:00:00.000Z", "2026-03-05T00:00:00.000Z");
		expect((await index.listForSubject("user-1")).map((row) => row.session_id)).toEqual(["s2", "s1"]);
		// 打开会话会触发水合终态回落（onStatus → setStatus）：只同步状态，位置不动
		await index.setStatus("s1", "idle");
		expect((await index.listForSubject("user-1")).map((row) => row.session_id)).toEqual(["s2", "s1"]);
		// 真实对话活动（发消息）才把 s1 顶到最前
		await index.touch("s1", "running");
		expect((await index.listForSubject("user-1")).map((row) => row.session_id)).toEqual(["s1", "s2"]);
	});

	it("agent 过滤分支同样按最近活动排序", async () => {
		const db = setupDb();
		const index = createSessionIndex(createSqliteDatabase(db));
		await index.create({ sessionId: "w-old", subjectId: "user-1", agentSlug: "writer" });
		await index.create({ sessionId: "a-new", subjectId: "user-1", agentSlug: "assistant" });
		await index.create({ sessionId: "w-new", subjectId: "user-1", agentSlug: "writer" });
		stamp(db, "w-old", "2026-01-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z");
		stamp(db, "a-new", "2026-01-01T00:00:00.000Z", "2026-03-04T00:00:00.000Z");
		stamp(db, "w-new", "2026-01-01T00:00:00.000Z", "2026-03-03T00:00:00.000Z");
		expect((await index.listForSubject("user-1", { agentSlug: "writer" })).map((row) => row.session_id)).toEqual([
			"w-new",
			"w-old",
		]);
	});

	it("关键词在分页前检索标题与智能体，游标绑定关键词", async () => {
		const db = setupDb();
		const index = createSessionIndex(createSqliteDatabase(db));
		await index.create({ sessionId: "s1", subjectId: "owner", agentSlug: "assistant", title: "年度复盘" });
		await index.create({
			sessionId: "s2",
			subjectId: "owner",
			agentSlug: "writer",
			catalogEntryId: "cat-writer",
			title: "周报",
		});
		await index.create({ sessionId: "s3", subjectId: "owner", agentSlug: "assistant", title: "年度归档" });
		await index.create({ sessionId: "s4", subjectId: "owner", agentSlug: "writer", title: "年度计划" });
		await index.create({ sessionId: "foreign", subjectId: "another", agentSlug: "assistant", title: "年度复盘" });
		await index.setStatus("s3", "archived");
		stamp(db, "s1", "2026-01-01T00:00:00.000Z", "2026-03-03T00:00:00.000Z");
		stamp(db, "s2", "2026-01-01T00:00:00.000Z", "2026-03-02T00:00:00.000Z");
		stamp(db, "s3", "2026-01-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z");
		stamp(db, "s4", "2026-01-01T00:00:00.000Z", "2026-03-04T00:00:00.000Z");
		const ids = async (query: Parameters<typeof index.pageForSubject>[1]) =>
			(await index.pageForSubject("owner", query)).data.map((row) => row.session_id);
		expect(await ids({ q: "年度", includeArchived: false })).toEqual(["s4", "s1"]);
		expect(await ids({ q: "年度", includeArchived: true })).toEqual(["s4", "s1", "s3"]);
		expect(await ids({ q: "ASSISTANT", includeArchived: false })).toEqual(["s1"]);
		expect(await ids({ q: "writer", includeArchived: false })).toEqual(["s4", "s2"]);
		// 展示名命中的目录条目与标题、slug 命中取并集。
		expect(await ids({ q: "年度", includeArchived: false, catalogEntryIds: ["cat-writer"] })).toEqual([
			"s4",
			"s1",
			"s2",
		]);
		const first = await index.pageForSubject("owner", { q: "年度", includeArchived: true, limit: 2 });
		expect(first.data.map((row) => row.session_id)).toEqual(["s4", "s1"]);
		expect(first.next_page_token).not.toBeNull();
		expect(
			(
				await index.pageForSubject("owner", {
					q: "年度",
					includeArchived: true,
					limit: 2,
					pageToken: first.next_page_token as string,
				})
			).data.map((row) => row.session_id),
		).toEqual(["s3"]);
		await expect(
			index.pageForSubject("owner", {
				q: "周报",
				includeArchived: true,
				limit: 2,
				pageToken: first.next_page_token as string,
			}),
		).rejects.toThrow("游标无效");
	});

	it("缺省单页 50 条并保留最近活动的头部；显式 limit 生效", async () => {
		const db = setupDb();
		const index = createSessionIndex(createSqliteDatabase(db));
		for (let i = 0; i < 55; i += 1) {
			const id = `s-${String(i).padStart(2, "0")}`;
			await index.create({ sessionId: id, subjectId: "user-1", agentSlug: "assistant" });
			stamp(db, id, "2026-01-01T00:00:00.000Z", new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString());
		}
		const all = await index.listForSubject("user-1");
		expect(all).toHaveLength(50);
		expect(all[0]?.session_id).toBe("s-54");
		expect(all.at(-1)?.session_id).toBe("s-05");
		expect((await index.listForSubject("user-1", { limit: 2 })).map((row) => row.session_id)).toEqual(["s-54", "s-53"]);
	});

	it("HTTP 合同：limit 高于单页上限 200 被拒，200 可用", async () => {
		const directory = mkdtempSync(join(tmpdir(), "kit-index-list-http-"));
		close.push(() => rmSync(directory, { recursive: true, force: true }));
		const db = openDatabase(directory);
		close.push(() => db.close());
		const config = testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: directory, ADMIN_TOKEN: "test-admin" });
		const services = createKitServices(config, db);
		const { member } = await services.members.create(
			{
				username: "owner",
				display_name: "Owner",
				auth_type: "local",
				password_mode: "custom",
				password: "Index!List2026",
			},
			"admin:test",
		);
		await services.sessions.create({
			subjectId: member.member_id,
			agentSlug: "assistant",
			catalogEntryId: "cat-assistant",
			remoteAgentId: "mock",
		});
		await services.catalog.insert(
			CatalogAgentViewSchema.parse({
				id: "cat-assistant",
				slug: "assistant",
				display_name: "助理",
				capabilities: {},
				remote_agent_id: "mock",
				status: "listed",
				created_at: "2026-01-01T00:00:00.000Z",
				updated_at: "2026-01-01T00:00:00.000Z",
			}),
		);
		const app = createApp(services);
		const login = await app.request("/api/kit/auth/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "owner", password: "Index!List2026" }),
		});
		const headers = {
			authorization: `Bearer ${((await login.json()) as { data: { access_token: string } }).data.access_token}`,
		};
		expect((await app.request("/api/kit/sessions?limit=201", { headers })).status).toBe(400);
		const capped = await app.request("/api/kit/sessions?limit=200", { headers });
		expect(capped.status).toBe(200);
		expect(((await capped.json()) as { data: unknown[] }).data).toHaveLength(1);
		await services.sessionIndex.create({
			sessionId: "other-member-session",
			subjectId: "another",
			agentSlug: "private-agent",
		});
		expect((await app.request("/api/kit/session-agents")).status).toBe(401);
		const agents = await app.request("/api/kit/session-agents?subject_id=another", { headers });
		expect(agents.status).toBe(200);
		expect(await agents.json()).toEqual({ data: ["assistant"] });
		expect((await app.request("/api/kit/sessions?active_entry_only=true", { headers })).status).toBe(400);
		const filtered = await app.request(
			"/api/kit/sessions?agent_slug=assistant&active_entry_only=true&include_archived=false",
			{ headers },
		);
		expect(filtered.status).toBe(200);
		expect(((await filtered.json()) as { data: { agent_slug: string }[] }).data.map((row) => row.agent_slug)).toEqual([
			"assistant",
		]);
		const searched = await app.request("/api/kit/sessions?q=ASSISTANT&include_archived=false", { headers });
		expect(searched.status).toBe(200);
		expect(((await searched.json()) as { data: unknown[] }).data).toHaveLength(1);
		await services.catalog.insert(
			CatalogAgentViewSchema.parse({
				id: "cat-year-assistant",
				slug: "year-assistant",
				display_name: "年度助手",
				capabilities: {},
				remote_agent_id: "mock",
				status: "listed",
				created_at: "2026-01-01T00:00:00.000Z",
				updated_at: "2026-01-01T00:00:00.000Z",
			}),
		);
		await services.sessionIndex.create({
			sessionId: "display-name-session",
			subjectId: member.member_id,
			agentSlug: "year-assistant",
			catalogEntryId: "cat-year-assistant",
			title: "不相关标题",
		});
		await services.sessionIndex.create({
			sessionId: "unbound-same-slug",
			subjectId: member.member_id,
			agentSlug: "year-assistant",
		});
		const byDisplayName = await app.request("/api/kit/sessions?q=年度&include_archived=false", { headers });
		expect(byDisplayName.status).toBe(200);
		expect(
			((await byDisplayName.json()) as { data: { session_id: string }[] }).data.map((row) => row.session_id),
		).toEqual(["display-name-session"]);
		expect((await app.request("/api/kit/sessions?q=", { headers })).status).toBe(400);
		expect((await app.request(`/api/kit/sessions?q=${"x".repeat(101)}`, { headers })).status).toBe(400);
		expect((await app.request("/api/kit/sessions?page_token=invalid", { headers })).status).toBe(400);
	});
});
