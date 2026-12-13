import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDefaultFetch } from "@openagentpack/sdk";
import { expect, it, onTestFinished, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { WorkstationAgentsService } from "../src/service/personal/agents.ts";
import { WorkstationAccess } from "../src/utils/workstation-access.ts";

it("远端 Agent 创建响应丢失后，个人工作台重启仍保留 Operation，拒绝重放与上架", async () => {
	const root = await mkdtemp(join(tmpdir(), "kit-personal-publication-"));
	const config = loadConfig({
		KIT_DATA_DIR: root,
		KIT_GATEWAY: "sdk",
		KIT_SSO_ENABLED: "false",
		BAILIAN_API_KEY: "fixture-provider-key",
		BAILIAN_BASE_URL: "https://workstation.fixture.invalid/api/v1/agentstudio",
	});
	const start = () => createApp(config, { workstation: new WorkstationAccess("http://127.0.0.1:4855", "bailian") });
	let app: Awaited<ReturnType<typeof start>> | undefined;
	onTestFinished(async () => {
		setDefaultFetch(undefined);
		await app?.close();
		await rm(root, { recursive: true, force: true });
	});
	let creates = 0;
	setDefaultFetch(async (input, init) => {
		if (init?.method === "POST" && new URL(String(input)).pathname.endsWith("/agents")) {
			creates += 1;
			throw new TypeError("simulated connection loss after remote mutation");
		}
		throw new Error("Unexpected fixture request");
	});
	app = await start();
	const agents = app.get(WorkstationAgentsService);
	const draft = await agents.create();
	const id = draft.draft_id;
	if (!draft.base_revision) throw new Error("Expected editable draft revision");
	await agents.save(id, { name: "Unknown result", model: "qwen-plus", base_revision: draft.base_revision });
	const plan = await agents.plan(id);
	const confirmation = { plan_id: plan.plan_id, confirm_token: plan.confirm_token };
	const { operation_id: operationId } = await agents.publish(id, confirmation);
	await vi.waitFor(async () => {
		expect(await agents.operation(operationId)).toMatchObject({
			status: "failed",
			publication: { outcome: "unknown" },
		});
	});
	await app.close();
	app = undefined;
	app = await start();
	const restarted = app.get(WorkstationAgentsService);
	expect(await restarted.get(id)).toMatchObject({ operation_id: operationId, recovery_action: "read_result" });
	expect(await restarted.operation(operationId)).toMatchObject({
		status: "failed",
		publication: { outcome: "unknown" },
	});
	await expect(restarted.plan(id)).rejects.toMatchObject({ code: "conflict" });
	await expect(restarted.publish(id, confirmation)).rejects.toMatchObject({ code: "conflict" });
	await expect(restarted.planListing(id)).rejects.toMatchObject({ code: "conflict" });
	expect(creates).toBe(1);
});
