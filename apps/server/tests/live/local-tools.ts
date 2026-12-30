/**
 * KIT_LIVE=1 pnpm --filter @openagentpack/kit-server exec tsx tests/live/local-tools.ts
 * 仅操作本次创建且带有随机前缀和 metadata 的资源。真实员工服务和 SDK 网关，工具只返回合成数据。
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { eventDataOf, type LocalToolCall } from "@openagentkit/sdk/protocol";
import { getSession, type ProjectRuntimeContext } from "@openagentpack/sdk";
import type { KitRuntimeServices } from "../../src/app-env.ts";
import type { BailianCredentials } from "../../src/config.ts";
import { createBailianRest, workspaceBaseUrl } from "../../src/gateway/bailian/bailian-rest.ts";
import { buildSdkContext } from "../../src/gateway/bailian/sdk-context.ts";
import { localSourceRule } from "../../src/gateway/bailian/sdk-write-protection.ts";
import { SessionHistoryService } from "../../src/service/shared/session/session-history.ts";
import { openDatabase } from "../../src/store/db.ts";
import { testConfig } from "../helpers/config.ts";
import { createKitServices } from "../helpers/services.ts";
import { seedUsageMember } from "../helpers/usage-member.ts";
import { loadLiveEnv } from "./env.ts";
import { prepareAgent, verifyTools, withPublishedAgent } from "./local-tools-agent.ts";

const prefix = `kit-live-${new Date().toISOString().replace(/\D/g, "").slice(0, 12)}-${randomBytes(5).toString("hex")}`;
const metadata = { kit: "live-validation", prefix };
const owner = "live-owner";
const probe = {
	type: "function",
	name: `kit_local_mcp_${randomBytes(6).toString("hex")}`,
	description: "本机 MCP 获取合成校验码，label 为 sample。",
	parameters: { type: "object", properties: { label: { type: "string" } }, required: ["label"] },
};

function owned(value: unknown) {
	const tag = value as Record<string, unknown> | undefined;
	return tag?.kit === metadata.kit && tag.prefix === prefix;
}

async function verifySession(ctx: ProjectRuntimeContext, id: string, agent: string) {
	const detail = await getSession(ctx, id);
	const raw = detail.attributes as { id?: string; agent?: { id?: string }; metadata?: unknown };
	assert.ok(raw.id === id && raw.agent?.id === agent && owned(raw.metadata));
	return detail;
}

async function deleteSession(services: KitRuntimeServices, ctx: ProjectRuntimeContext, id: string, agent: string) {
	await services.sessions.closeStreams();
	await verifySession(ctx, id, agent);
	const { gateway } = services;
	const idle = async () => {
		const state = await gateway.getSession(id);
		return state?.status === "idle" && state.stop_reason?.type !== "requires_action";
	};
	if (!(await idle())) {
		await gateway.interrupt(id).catch(() => undefined);
		for (let i = 0; i < 25 && !(await idle()); i++) await wait(1000);
	}
	assert.ok(await idle());
	await gateway.deleteSession(id).catch(() => undefined);
	assert.equal(await gateway.getSession(id), null);
	console.log("[live] 已核实临时 Session 删除后返回 404");
}

async function respond(
	services: KitRuntimeServices,
	session: string,
	call: LocalToolCall,
	step: number,
	value: string,
) {
	assert.equal(call.name, ["kit_local_catalog", "kit_local_call", "kit_local_read"][step]);
	assert.deepEqual(
		call.arguments,
		step === 2 ? { path: "verify.txt" } : step === 0 ? {} : { name: probe.name, arguments: { label: "sample" } },
	);
	const result = await services.kitSessions.submitLocalToolOutput(owner, session, {
		request_event_id: call.request_event_id,
		session_thread_id: call.session_thread_id,
		call_id: call.call_id,
		output: step === 0 ? JSON.stringify({ tools: [probe] }) : value,
		is_error: false,
	});
	assert.equal(result.event_ids.length, 1);
	console.log(`[live] 第 ${step + 1} 个预置 Function 已按原请求及线程回填`);
}

async function converse(services: KitRuntimeServices, session: string) {
	const { kitSessions, gateway } = services;
	const initial = await kitSessions.localTools(owner, session);
	assert.deepEqual(initial, { pending: [], mode: "preset", write_protection: "read_only" });
	const sent = await kitSessions.send(owner, session, {
		text: "请用本机 MCP 查询 sample 校验码，先调用 kit_local_catalog，再调用 kit_local_call。只输出校验码。",
	});
	assert.equal(sent.event_ids.length, 1);
	let catalog: LocalToolCall | undefined;
	const value = `CHECK${randomBytes(8).toString("hex").toUpperCase()}`;
	const submitted = new Set<string>();
	const deadline = Date.now() + 120_000;
	while (Date.now() < deadline) {
		await wait(1000);
		const info = await gateway.getSession(session);
		if (info?.status !== "idle") continue;
		if (info.stop_reason?.type === "end_turn") break;
		const state = await kitSessions.localTools(owner, session);
		assert.equal(state.mode, "preset");
		if (!state.pending.length) continue;
		assert.equal(state.pending.length, 1);
		assert.equal(state.turn_event_id, sent.event_ids[0]);
		const call = state.pending[0]!;
		assert.ok(!submitted.has(call.call_id));
		if (catalog) {
			assert.deepEqual(state.catalogs, [
				{
					request_event_id: call.request_event_id,
					catalog_request_event_id: catalog.request_event_id,
					catalog_call_id: catalog.call_id,
					...(catalog.session_thread_id ? { session_thread_id: catalog.session_thread_id } : {}),
				},
			]);
		}
		await respond(services, session, call, submitted.size, value);
		catalog ??= call;
		submitted.add(call.call_id);
	}
	assert.equal((await gateway.getSession(session))?.stop_reason?.type, "end_turn");
	assert.equal(submitted.size, 2);
	const events = await new SessionHistoryService(gateway).readSessionHistory(session);
	const requests = events.filter((event) => event.type === "function_call");
	const outputs = events.filter((event) => event.type === "function_call_output");
	assert.equal(requests.length, 2);
	assert.equal(outputs.length, 2);
	for (const id of submitted) {
		assert.ok(requests.some((event) => eventDataOf(event)?.call_id === id));
		assert.ok(outputs.some((event) => eventDataOf(event)?.call_id === id));
	}
	const answer = events.findLast((event) => event.type === "message" && event.role === "assistant");
	assert.ok(answer?.content?.some((part) => part.text?.includes(value)));
	console.log("[live] 已验证两组请求和回填、最终校验码及 end_turn");
}

/** 复用同一个真实会话，上一轮已返回扩展清单。文件请求仍须走独立声明。 */
async function directRead(services: KitRuntimeServices, session: string) {
	const { kitSessions, gateway } = services;
	const sent = await kitSessions.send(owner, session, {
		text: "请直接读取我电脑项目根目录的 verify.txt，只回复其中的单行校验码。",
	});
	assert.equal(sent.event_ids.length, 1);
	const value = `READ${randomBytes(8).toString("hex").toUpperCase()}`;
	const deadline = Date.now() + 90000;
	let submitted = false;
	while (Date.now() < deadline) {
		await wait(900);
		const info = await gateway.getSession(session);
		if (info?.status !== "idle") continue;
		if (info.stop_reason?.type === "end_turn" && submitted) break;
		if (info.stop_reason?.type !== "requires_action") continue;
		const state = await kitSessions.localTools(owner, session);
		if (state.turn_event_id !== sent.event_ids[0] || !state.pending.length) continue;
		assert.equal(state.pending.length, 1);
		assert.ok(!submitted && !state.catalogs?.length);
		await respond(services, session, state.pending[0]!, 2, value);
		submitted = true;
	}
	assert.ok(submitted);
	assert.equal((await gateway.getSession(session))?.stop_reason?.type, "end_turn");
	const events = await new SessionHistoryService(gateway).readSessionHistory(session);
	const start = events.findIndex((e) => e.event_id === sent.event_ids[0]);
	assert.ok(start >= 0);
	const turn = events.slice(start + 1);
	const calls = turn.filter((e) => e.type === "function_call" || e.type === "tool_call");
	const outputs = turn.filter((e) => e.type === "function_call_output");
	assert.equal(calls.length, 1);
	assert.equal(outputs.length, 1);
	assert.equal(eventDataOf(calls[0]!)?.name, "kit_local_read");
	assert.equal(eventDataOf(outputs[0]!)?.call_id, eventDataOf(calls[0]!)?.call_id);
	assert.ok(
		turn.findLast((e) => e.type === "message" && e.role === "assistant")?.content?.some((b) => b.text?.includes(value)),
	);
	console.log("[live] 文件直调一次，无清单与云读，原调用回填一次并核对终态");
}

async function run(services: KitRuntimeServices, db: DatabaseSync, credentials: BailianCredentials, model: string) {
	assert.match(workspaceBaseUrl(credentials), /^https:\/\/[a-z0-9.-]+\.maas\.aliyuncs\.com\/api\/v1\/agentstudio$/i);
	const ctx = await buildSdkContext(credentials);
	const prepared = await prepareAgent(services, db, metadata, model);
	await withPublishedAgent(ctx, prepared, async (agent, version) => {
		const { id } = await createBailianRest(credentials).createSessionWithResources({
			agentId: agent,
			agentVersion: version,
			title: prefix,
			metadata,
		});
		assert.match(id, /^sesn_[a-zA-Z0-9_-]+$/);
		try {
			const detail = await verifySession(ctx, id, agent);
			assert.equal(detail.id, id);
			const snapshot = detail.attributes.agent as { version?: number; tools?: unknown };
			assert.equal(snapshot.version, version);
			assert.ok((snapshot as { system?: string }).system?.endsWith(localSourceRule));
			verifyTools(snapshot.tools);
			console.log("[live] SDK detail.id 与会话标识一致，已核验临时资源归属");
			const entry = await services.catalog.upsert({ slug: "probe", display_name: "Probe", remote_agent_id: agent });
			await services.catalog.setStatus("probe", "listed");
			await services.sessionIndex.create({
				sessionId: id,
				subjectId: owner,
				agentSlug: "probe",
				catalogEntryId: entry.id,
			});
			await converse(services, id);
			await directRead(services, id);
		} finally {
			await deleteSession(services, ctx, id, agent);
		}
	});
}

async function main() {
	if (process.env.KIT_LIVE !== "1") {
		console.log("[live] 未显式启用 KIT_LIVE=1，跳过验证");
		return;
	}
	const env = await loadLiveEnv();
	const dir = await mkdtemp(join(tmpdir(), "kit-live-local-tools-"));
	try {
		const config = testConfig({
			KIT_DATA_DIR: dir,
			KIT_MONGODB_URL: "off",
			KIT_GATEWAY: "sdk",
			BAILIAN_API_KEY: env.BAILIAN_API_KEY,
			BAILIAN_WORKSPACE_ID: env.BAILIAN_WORKSPACE_ID,
			BAILIAN_BASE_URL: env.BAILIAN_BASE_URL,
		});
		assert.ok(config.bailian);
		const db = await openDatabase(dir);
		const services = createKitServices(config, db);
		try {
			const now = new Date().toISOString();
			await seedUsageMember(
				db,
				{
					member_id: owner,
					username: owner,
					display_name: "Probe",
					has_password: false,
					status: "active",
					created_at: now,
					updated_at: now,
				},
				"unused",
			);
			await run(services, db, config.bailian, env.KIT_LIVE_MODEL ?? "qwen3.8-max");
		} finally {
			await services.close();
		}
	} finally {
		await rm(dir, { force: true, recursive: true });
	}
}

await main().catch(() => {
	// 上游错误和断言可能包含请求正文、资源身份或凭据，禁止原样输出。
	console.error("[live] 本地 Function 验证失败，请核对最后成功步骤及临时资源清理提示");
	process.exitCode = 1;
});
