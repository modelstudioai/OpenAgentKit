import type { OperationView } from "@openagentkit/sdk/protocol";
import { describe, expect, it, vi } from "vitest";
import { ConfirmGate } from "../src/service/shared/confirm-gate.ts";
import type { OperationService } from "../src/service/shared/operations.ts";
import { McpTrainingService } from "../src/service/staff/mcp-training.ts";
import { testConfig } from "./helpers/config.ts";

describe("MCP 训练提交与取消", () => {
	it("只有确认后提交一次，所有请求限定在同一业务空间，取消回读以 CANCELED 为准", async () => {
		const workspaceId = "ws-trainingtest";
		const rows = new Map<string, OperationView>();
		const operations = {
			get: async (id: string) => rows.get(id) ?? null,
			create: async (input: {
				operationId: string;
				kind: string;
				initial: Pick<OperationView, "status" | "phase" | "result">;
			}) => {
				if (rows.has(input.operationId)) throw new Error("duplicate");
				const row = {
					operation_id: input.operationId,
					kind: input.kind,
					...input.initial,
					progress: 0,
					log: [],
					created_at: "",
					updated_at: "",
				};
				rows.set(input.operationId, row);
				return row;
			},
			update: async (id: string, patch: Partial<OperationView>) => {
				const current = rows.get(id);
				if (!current) return null;
				const row = { ...current, ...patch };
				rows.set(id, row);
				return row;
			},
			claimPhase: async (id: string, phase: string, next: string) => {
				const row = rows.get(id);
				if (!row || row.phase !== phase) return false;
				rows.set(id, { ...row, phase: next });
				return true;
			},
		};
		const dataDir = mkdtempSync(join(tmpdir(), "kit-mcp-training-"));
		const config = testConfig({
			KIT_DATA_DIR: dataDir,
			KIT_GATEWAY: "sdk",
			KIT_CONFIRM_SECRET: "temporary-test-secret",
			BAILIAN_API_KEY: "test-key",
			BAILIAN_WORKSPACE_ID: workspaceId,
			KIT_MCP_TRAINING_FILE_IDS: "file-test",
		});
		const service = new McpTrainingService(config, new ConfirmGate(config), operations as unknown as OperationService);
		const events: string[] = [];
		let cancellationAttempts = 0;
		const signal = new AbortController().signal;
		const draft = { model: "qwen3-4b-instruct-2507", trainingFile: "file-test", hyper: {}, demo: true };
		const send = (name: string, args: unknown = {}, subject = "member") =>
			service.handle(subject, '["session","call"]', name, args, signal);
		const cancel = () => {
			events.push("cancel");
			return ++cancellationAttempts === 1
				? Response.json({ request_id: "request-queued", code: "UnsupportedOperation" }, { status: 400 })
				: Response.json({ request_id: "request-cancel", output: { status: "success" } });
		};
		vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
			const url = new URL(input);
			expect(url.hostname).toBe(`${workspaceId}.cn-beijing.maas.aliyuncs.com`);
			expect(new Headers(init.headers).get("X-DashScope-WorkSpace")).toBe(workspaceId);
			if (url.pathname.endsWith("fine-tunes-params"))
				return Response.json({
					output: {
						hyper_params: [
							{ name: "n_epochs", defaultValue: "3", data_range: ["1", "200"], step: 1 },
							{ name: "batch_size", defaultValue: "128", data_range: ["8", "2048"], step: 8 },
							{ name: "max_length", defaultValue: "32768", data_range: ["500", "131072"] },
						],
					},
				});
			if (url.pathname.endsWith("/files/file-test"))
				return Response.json({
					data: { file_id: "file-test", name: "test.jsonl", purpose: "fine-tune", workspace_id: workspaceId },
				});
			if (url.pathname.endsWith("/fine-tunes")) {
				events.push("create");
				expect(JSON.parse(String(init.body)).hyper_parameters).toEqual({ n_epochs: 1, batch_size: 8, max_length: 500 });
				return Response.json({
					request_id: "request-create",
					output: { job_id: "ft-demo", status: "PENDING", workspace_id: workspaceId },
				});
			}
			if (url.pathname.endsWith("/cancel")) return cancel();
			events.push("status");
			return Response.json({
				output: {
					job_id: "ft-demo",
					status: cancellationAttempts < 2 ? "RUNNING" : "CANCELED",
					workspace_id: workspaceId,
					usage: 0,
				},
			});
		});
		try {
			await expect(send("training_commit")).rejects.toMatchObject({ code: "confirmation_required" });
			const preview = (await send("training_plan", draft)) as { planId: string; confirmToken: string };
			expect(events).toEqual([]);
			await expect(send("training_commit", preview, "other")).rejects.toMatchObject({ code: "confirmation_required" });
			await send("training_commit", preview);
			await expect(send("training_commit", preview)).rejects.toMatchObject({ code: "confirmation_required" });
			await vi.waitFor(
				async () => {
					await expect(send("training_status")).resolves.toMatchObject({
						operation: {
							phase: "canceled",
							terminal: true,
							receipt: {
								jobId: "ft-demo",
								status: "CANCELED",
								workspaceId,
								createRequestId: "request-create",
								cancelRequestId: "request-cancel",
							},
						},
					});
				},
				{ timeout: 5000 },
			);
			expect(events).toEqual(["create", "cancel", "status", "cancel", "status"]);
		} finally {
			service.onModuleDestroy();
			vi.unstubAllGlobals();
			rmSync(dataDir, { recursive: true, force: true });
		}
	});
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
