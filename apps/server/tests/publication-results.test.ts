import { setDefaultFetch } from "@openagentpack/sdk";
import { expect, it, onTestFinished, vi } from "vitest";
import { captureSystemLogs } from "./helpers/system-log.ts";
import { fixture } from "./helpers/yaml-draft.ts";

it("发布进度写入失败后仍保存发布结果并完成批次", async () => {
	const logs = captureSystemLogs();
	onTestFinished(logs.restore);
	const t = await fixture();
	const draft = await t.create();
	await t.agent(draft);
	const store = t.services.operations;
	const update = store.update.bind(store);
	let failedProgressWrites = 0;
	vi.spyOn(store, "update").mockImplementation(async (id, patch) => {
		if (patch.progress === 0.1 && patch.phase === "executing") {
			failedProgressWrites++;
			throw new Error("injected progress write failure");
		}
		return update(id, patch);
	});

	const operation = await t.wait((await t.publish(draft, await t.plan(draft))).operation_id);
	expect(failedProgressWrites).toBe(1);
	expect(operation).toMatchObject({ status: "succeeded", publication: { outcome: "succeeded" } });
	expect(
		logs.entries.filter(
			(entry) => entry.operation_id === operation.operation_id && entry.event === "publication.failed",
		),
	).toEqual([]);
	expect(await t.value(`/api/admin/resource-drafts/${draft.draft_id}`)).toMatchObject({
		status: "published",
		resources: [{ type: "agent" }],
		cleanup_pending: false,
	});
});

it("发布成功后 Operation 终态写入失败记录本地持久化错误，保留已发布回执", async () => {
	const logs = captureSystemLogs();
	onTestFinished(logs.restore);
	const t = await fixture();
	const draft = await t.create();
	await t.agent(draft);
	t.db.exec(`CREATE TEMP TRIGGER reject_operation_success BEFORE UPDATE OF status ON kit_operations
		WHEN NEW.status = 'succeeded' BEGIN SELECT RAISE(ABORT, 'private operation storage failure'); END`);
	const operation = await t.wait((await t.publish(draft, await t.plan(draft))).operation_id);
	expect(operation).toMatchObject({ status: "failed", publication: { outcome: "succeeded" } });
	expect(await t.value(`/api/admin/resource-drafts/${draft.draft_id}`)).toMatchObject({ status: "published" });
	const entries = logs.entries.filter((entry) => entry.operation_id === operation.operation_id);
	expect(entries).toEqual([
		expect.objectContaining({
			component: "operation",
			event: "operation.persist_failed",
			phase: "done",
			outcome: "succeeded",
		}),
	]);
	expect(JSON.stringify(entries)).not.toContain("private operation storage failure");
});

it("只有发布长任务记录发布失败，缺少结构化结果时保留未知状态", async () => {
	const logs = captureSystemLogs();
	onTestFinished(logs.restore);
	const t = await fixture();
	const fail = async () => {
		throw new Error("private operation error");
	};
	const publication = await t.services.runner.run({ kind: "resourceDraft.publish", fn: fail });
	const other = await t.services.runner.run({ kind: "other", fn: fail });
	expect((await t.wait(publication)).status).toBe("failed");
	expect((await t.wait(other)).status).toBe("failed");
	expect(logs.entries.filter((entry) => entry.event === "publication.failed")).toEqual([
		expect.objectContaining({ operation_id: publication, phase: "run", outcome: "unknown", error_code: "internal" }),
	]);
	expect(JSON.stringify(logs.entries)).not.toContain("private operation error");
});

it("Vault 已创建但凭据失败时持久保留已知 ID，不将未完成资源写成完整 State 或允许重发", async () => {
	const logs = captureSystemLogs();
	onTestFinished(logs.restore);
	const calls: string[] = [];
	setDefaultFetch(async (input, init) => {
		const path = new URL(String(input)).pathname.replace("/api/v1/agentstudio", "");
		calls.push(`${init?.method ?? "GET"} ${path}`);
		if (path === "/vaults" && init?.method === "POST")
			return Response.json({ id: "vault_created", name: "partial vault" });
		if (path === "/vaults/vault_created/credentials" && init?.method === "POST")
			return Response.json({ code: "InvalidCredential", message: "private credential response" }, { status: 400 });
		throw new Error("unexpected fixture request");
	});
	const t = await fixture("sdk");
	const draft = await t.create();
	await t.value(`${t.base(draft)}/vaults`, "POST", {
		base_revision: await t.revision(draft),
		display_name: "partial vault",
		credentials: [
			{
				name: "service",
				secret_name: "API_TOKEN",
				secret_value: "private fixture credential",
				allowed_hosts: ["api.example.com"],
				acknowledged: true,
			},
		],
	});
	const operation = await t.wait((await t.publish(draft, await t.plan(draft))).operation_id);
	expect(operation).toMatchObject({
		status: "failed",
		publication: {
			outcome: "unknown",
			mutation_started: true,
			resources: [{ type: "vault", status: "unknown", remote_id: "vault_created" }],
		},
	});
	expect(JSON.stringify(operation)).not.toContain("private credential response");
	expect(JSON.stringify(operation)).not.toContain("private fixture credential");
	const entries = logs.entries.filter((entry) => entry.operation_id === operation.operation_id);
	expect(entries).toEqual([
		expect.objectContaining({
			level: "error",
			component: "publication",
			event: "publication.failed",
			plane: "control",
			outcome: "unknown",
			phase: "execute",
			error_code: "resource.provider_failed",
			provider_status: 400,
		}),
	]);
	const systemOutput = JSON.stringify(logs.entries);
	for (const secret of ["private credential response", "private fixture credential", "vault_created"]) {
		expect(systemOutput).not.toContain(secret);
	}
	expect(JSON.parse((await t.document(draft.draft_id))!.sdk_state_json).resources).toEqual([]);
	expect((await t.document(draft.draft_id))?.proof_json).toBeNull();
	await t.restart();
	expect((await t.services.operations.get(operation.operation_id))?.publication).toEqual(operation.publication);
	expect(await t.value(`/api/admin/resource-drafts/${draft.draft_id}`)).toMatchObject({
		recovery_action: "read_result",
	});
	expect((await t.request(`${t.base(draft)}/plan`, "POST", { action: "publish" })).status).toBe(409);
	expect((await t.request(`/api/admin/resource-drafts/${draft.draft_id}/finalize`, "POST")).status).toBe(409);
	expect(calls).toEqual(["POST /vaults", "POST /vaults/vault_created/credentials"]);
});

it("SDK 成功后 StateBackend 最终保存失败仍保留逐资源结果；报告不能替代成功证明", async () => {
	let posts = 0;
	setDefaultFetch(async (input, init) => {
		const path = new URL(String(input)).pathname;
		if (init?.method === "POST" && path.endsWith("/agents")) {
			posts++;
			return Response.json({ id: "agent_known", version: 3, name: "batch agent" });
		}
		throw new Error("unexpected fixture request");
	});
	const t = await fixture("sdk");
	const draft = await t.create();
	await t.agent(draft);
	const confirmation = await t.plan(draft);
	let saves = 0;
	t.onStateWrite((state) => {
		if (state.includes("agent_known") && ++saves > 1) throw new Error("private storage error");
	});
	const operation = await t.wait((await t.publish(draft, confirmation)).operation_id);
	expect(operation).toMatchObject({
		status: "failed",
		publication: {
			outcome: "unknown",
			mutation_started: true,
			resources: [{ status: "succeeded", remote_id: "agent_known", version: 3 }],
		},
		error_details: { code: "publication.state_persist_failed", phase: "persist_state", mutation_started: true },
	});
	expect(JSON.stringify(operation)).not.toContain("private storage error");
	expect((await t.document(draft.draft_id))?.proof_json).toBeNull();
	const persisted = operation.publication;
	await t.restart();
	expect((await t.services.operations.get(operation.operation_id))?.publication).toEqual(persisted);
	expect(await t.value(`/api/admin/resource-drafts/${draft.draft_id}`)).toMatchObject({
		recovery_action: "read_result",
	});
	expect((await t.request(`${t.base(draft)}/plan`, "POST", { action: "publish" })).status).toBe(409);
	expect((await t.request(`/api/admin/resource-drafts/${draft.draft_id}/finalize`, "POST")).status).toBe(409);
	expect(posts).toBe(1);
});

it("新增结果列兼容历史 Operation；重启保留已知结果并标记中断，不能从报告恢复成功", async () => {
	const t = await fixture();
	const store = t.services.operations;
	await store.create({ operationId: "legacy", kind: "resourceDraft.publish" });
	await store.update("legacy", { status: "failed", error: "legacy message" });
	await store.create({ operationId: "interrupted", kind: "resourceDraft.publish" });
	const report = {
		outcome: "succeeded" as const,
		mutation_started: true,
		resources: [
			{ type: "agent" as const, id: "main", status: "succeeded" as const, remote_id: "agent_known", version: 2 },
		],
	};
	await store.update("interrupted", { status: "running", publication: report });
	await t.restart();
	expect(await t.services.operations.get("legacy")).toMatchObject({ status: "failed", error: "legacy message" });
	expect(await t.services.operations.get("legacy")).not.toHaveProperty("publication");
	expect(await t.services.operations.get("legacy")).not.toHaveProperty("error_details");
	expect(await t.services.operations.get("interrupted")).toMatchObject({
		status: "failed",
		phase: "interrupted",
		publication: report,
		error_details: { phase: "interrupted", mutation_started: true, retryable: false },
	});
});
