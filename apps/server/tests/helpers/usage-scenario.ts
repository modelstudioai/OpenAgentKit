import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEvent, UsageLimitConfig } from "@openagentkit/sdk/protocol";
import { afterEach, vi } from "vitest";
import type { GatewaySessionInfo } from "../../src/gateway/types.ts";
import { createMockGateway } from "../../src/module/gateways.ts";
import { AuditService } from "../../src/service/shared/audit.ts";
import { MemberDirectoryService } from "../../src/service/shared/member-directory.ts";
import { SessionHistoryService } from "../../src/service/shared/session/session-history.ts";
import { SessionRuntimeService } from "../../src/service/shared/session/session-runtime.ts";
import { TemplateCatalogService } from "../../src/service/shared/templates.ts";
import { SessionUsageSnapshotService } from "../../src/service/shared/usage/session-usage-snapshot.ts";
import { UsageAccountingService } from "../../src/service/shared/usage/usage-accounting.ts";
import { UsageLimitService } from "../../src/service/shared/usage/usage-limits.ts";
import { openDatabase } from "../../src/store/db.ts";
import { createSqliteDatabase } from "../../src/store/sqlite.ts";
import { createEventBufferRegistry } from "../../src/utils/event-buffer.ts";
import { createCatalogFixture, createSessionIndexFixture } from "./agent-access.ts";
import { seedUsageMember } from "./usage-member.ts";

export const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});
export const unlimited: UsageLimitConfig = {
	monthly_tokens: null,
	monthly_active_seconds: null,
	daily_tokens: null,
	daily_active_seconds: null,
};
/** 模版条目 fixture：catalog slug 与 setup 的会话 agentSlug 同名，限额外部数据最少。 */
export function entryId(db: Awaited<ReturnType<typeof openDatabase>>) {
	const row = db.prepare("SELECT id FROM catalog_agents WHERE slug = 'agent' AND deleted_at IS NULL").get();
	return typeof row?.id === "string" ? row.id : undefined;
}
export async function listing(db: Awaited<ReturnType<typeof openDatabase>>) {
	const catalog = createCatalogFixture(createSqliteDatabase(db));
	const templates = new TemplateCatalogService(createSqliteDatabase(db));
	const entry = await catalog.create({ slug: "agent", display_name: "模版条目", remote_agent_id: "remote-x" });
	const created = await templates.createInitialVersion({
		name: "客服模版",
		remote_agent_id: "remote-x",
		remote_agent_name: "xktest",
		remote_environment_id: "env-x",
		remote_environment_name: "default",
		description: "",
		opening_remarks: "",
		suggested_prompts: [],
		files: [],
		memory_stores: [],
		vault_ids: [],
		category: "general",
	});
	await templates.linkCatalog(created.template_id, entry.id);
	db.prepare("UPDATE kit_sessions SET catalog_entry_id = ? WHERE agent_slug = 'agent'").run(entry.id);
	db.prepare("UPDATE kit_session_usage SET catalog_entry_id = ? WHERE agent_slug = 'agent'").run(entry.id);
	return created.template_id;
}
export function detail(id: string, input = 0, output = 0, seconds = 0): GatewaySessionInfo {
	return {
		session_id: id,
		status: "idle",
		usage: { input_tokens: input, output_tokens: output },
		stats: { active_seconds: seconds },
	};
}
export async function setup(cutover: string | null = "2026-12-01T16:00:00.000Z") {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-usage-limits-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const db = await openDatabase(dataDir);
	cleanup.push(() => db.close());
	// 旧口径回归只运行在切换前。新口径用例传入实际切换点或由服务生成。
	if (cutover) db.prepare("INSERT INTO kit_usage_calendar (id,cutover_at) VALUES ('event_v1',?)").run(cutover);
	const index = createSessionIndexFixture(createSqliteDatabase(db));
	const snapshots = new SessionUsageSnapshotService(createSqliteDatabase(db));
	const store = new UsageAccountingService(createSqliteDatabase(db));
	const gateway = createMockGateway();
	const details = new Map<string, GatewaySessionInfo>();
	const events = new Map<string, SessionEvent[]>();
	let current = new Date("2026-10-31T23:59:00.000Z");
	let sequence = 0;
	const get = vi.spyOn(gateway, "getSession").mockImplementation(async (id) => details.get(id) ?? null);
	vi.spyOn(gateway, "listEvents").mockImplementation(async (id) => ({
		events: events.get(id) ?? [],
		next_page_token: null,
	}));
	async function member(id = "member_a") {
		await seedUsageMember(
			db,
			{
				member_id: id,
				username: id,
				display_name: id,
				has_password: true,
				status: "active",
				created_at: current.toISOString(),
				updated_at: current.toISOString(),
			},
			"unused",
		);
	}
	async function session(id = "s", owner = "member_a") {
		await index.create({ sessionId: id, subjectId: owner, agentSlug: "agent", catalogEntryId: entryId(db) });
		details.set(id, detail(id));
		events.set(id, []);
	}
	const send = vi.fn(async (id = "s") => {
		const eventId = `sent-${++sequence}`;
		events.get(id)?.push(
			{ event_id: eventId, type: "message", role: "user", content: [] },
			{
				event_id: `running-${sequence}`,
				type: "session_status",
				content: [],
				metadata: { status: "running" },
			},
		);
		const previous = details.get(id)!;
		details.set(id, { ...previous, status: "running" });
		return { event_ids: [eventId] };
	});
	function complete(id = "s", input = 120, output = 80, seconds = 2) {
		details.set(id, detail(id, input, output, seconds));
		events.get(id)?.push({
			event_id: `idle-${++sequence}`,
			type: "session_status",
			content: [],
			metadata: { status: "idle", stop_reason: { type: "completed" } },
		});
	}
	const make = (database = db, timeoutMs = 50) =>
		new UsageLimitService(
			new UsageAccountingService(createSqliteDatabase(database)),
			new MemberDirectoryService(createSqliteDatabase(database)),
			createSessionIndexFixture(createSqliteDatabase(database)),
			new SessionUsageSnapshotService(createSqliteDatabase(database)),
			gateway,
			new SessionHistoryService(gateway),
			new AuditService(createSqliteDatabase(database)),
			createEventBufferRegistry(),
			{ usageLimitTiming: { now: () => current, timeoutMs } },
			createSqliteDatabase(database),
			new SessionRuntimeService(),
		);
	await member();
	await session();
	const service = make();
	return {
		db,
		dataDir,
		index,
		snapshots,
		store,
		gateway,
		details,
		events,
		get,
		member,
		session,
		send,
		complete,
		service,
		make,
		time: (iso: string) => {
			current = new Date(iso);
		},
		run: (key: string, id = "s") =>
			service.runSend(id, { text: "hello", clientMessageId: key }, undefined, () => send(id)),
	};
}
