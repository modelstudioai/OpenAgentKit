import { setDefaultFetch } from "@openagentpack/sdk";
import { expect, it, vi } from "vitest";
import { installPublicationTransport } from "../src/gateway/bailian/sdk-agent-publication.ts";
import { fixture } from "./helpers/yaml-draft.ts";

it("远端写入全失败后保留原批次，同一管理员可以用空批次显式发布新配置", async () => {
	const writes: string[] = [];
	let failWrite = true;
	let finishWrite!: () => void;
	const writing = new Promise<void>((resolve) => {
		finishWrite = resolve;
	});
	let tools: unknown;
	installPublicationTransport(async (input, init) => {
		if (init?.method === "GET" && new URL(String(input)).pathname.endsWith("/agents/agent_new_batch"))
			return Response.json({ id: "agent_new_batch", version: 1, name: "batch agent", tools });
		expect(new URL(String(input)).pathname).toMatch(/\/agents$/);
		expect(init?.method).toBe("POST");
		const request = JSON.parse(String(init?.body));
		writes.push(request.system);
		tools = request.tools;
		if (failWrite) {
			await writing;
			return Response.json({ code: "InvalidAgent" }, { status: 400 });
		}
		return Response.json({ id: "agent_new_batch", version: 1, name: "batch agent" });
	});
	const t = await fixture("sdk");
	const old = await t.create();
	await t.agent(old, "previous-batch-only");
	const { operation_id } = await t.publish(old, await t.plan(old));
	try {
		await vi.waitFor(() => expect(writes).toHaveLength(1));
		expect(await t.create()).toMatchObject({ draft_id: old.draft_id, status: "publishing" });
	} finally {
		finishWrite();
	}
	expect(await t.wait(operation_id)).toMatchObject({
		status: "failed",
		publication: { outcome: "unknown", mutation_started: true, resources: [{ status: "unknown" }] },
	});
	const retained = await t.document(old.draft_id);
	expect(retained).toMatchObject({ yaml: expect.stringContaining("previous-batch-only"), proof_json: null });
	expect(await t.value("/api/admin/resource-drafts/active")).toBeNull();

	const next = await t.create();
	expect(next.draft_id).not.toBe(old.draft_id);
	expect(await t.value(`${t.base(next)}/declarations`)).toEqual([]);
	expect(JSON.parse((await t.document(next.draft_id))!.sdk_state_json)).toEqual({ resources: [] });
	expect(await t.value(`/api/admin/resource-drafts/${old.draft_id}`)).toMatchObject({
		recovery_action: "read_result",
		operation_id,
	});
	expect((await t.request(`${t.base(old)}/plan`, "POST", { action: "publish" })).status).toBe(409);
	expect((await t.request(`/api/admin/resource-drafts/${old.draft_id}/discard`, "POST")).status).toBe(409);
	expect(await t.create()).toMatchObject({ draft_id: next.draft_id });

	failWrite = false;
	await t.agent(next, "new-batch-only");
	const plan = await t.plan(next);
	expect(writes).toEqual(["previous-batch-only"]);
	expect(await t.wait((await t.publish(next, plan)).operation_id)).toMatchObject({ status: "succeeded" });
	expect(writes).toEqual(["previous-batch-only", "new-batch-only"]);
	expect(await t.document(old.draft_id)).toEqual(retained);
});

it("发布进度写入失败后仍保存发布结果并完成批次", async () => {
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
	expect(await t.value(`/api/admin/resource-drafts/${draft.draft_id}`)).toMatchObject({
		status: "published",
		resources: [{ type: "agent" }],
		cleanup_pending: false,
	});
});

it("Vault 已创建但凭据失败时持久保留已知 ID，不将未完成资源写成完整 State 或允许重发", async () => {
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
	let tools: unknown;
	installPublicationTransport(async (input, init) => {
		const path = new URL(String(input)).pathname;
		if (init?.method === "GET" && path.endsWith("/agents/agent_known"))
			return Response.json({ id: "agent_known", version: 3, name: "batch agent", tools });
		if (init?.method === "POST" && path.endsWith("/agents")) {
			posts++;
			tools = JSON.parse(String(init.body)).tools;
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
