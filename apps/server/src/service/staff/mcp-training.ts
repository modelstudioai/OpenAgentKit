import { createHash, randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import {
	KitError,
	type McpTrainingDraft,
	McpTrainingDraftSchema,
	McpTrainingModelSchema,
	type OperationView,
} from "@openagentkit/sdk/protocol";
import { z } from "zod";
import type { ServerConfig } from "../../config.ts";
import { TrainingApi, TrainingApiError, type TrainingParam } from "../../gateway/shared/training-api.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { ConfirmGate } from "../shared/confirm-gate.ts";
import { OperationService } from "../shared/operations.ts";

const ACTION = "training.create";
const TERMINAL = new Set(["CANCELED", "SUCCEEDED", "FAILED"]);
const DEFAULT_MODEL = "qwen3-4b-instruct-2507";
const ConfirmSchema = z.object({ planId: z.uuid(), confirmToken: z.string().min(1).max(4096) });
const ReceiptSchema = z.object({
	workspaceId: z.string(),
	jobName: z.string(),
	demo: z.boolean(),
	jobId: z.string().optional(),
	status: z.string().optional(),
	createRequestId: z.string().optional(),
	cancelRequestId: z.string().optional(),
	usage: z.number().optional(),
});
type Receipt = z.infer<typeof ReceiptSchema>;
type SaveReceipt = (phase: string, status?: OperationView["status"]) => Promise<void>;
type Plan = {
	subject: string;
	scope: string;
	workspaceId: string;
	draft: McpTrainingDraft;
	payload: Record<string, unknown>;
	jobName: string;
	expiresAt: number;
};

const descriptions: Record<string, string> = {
	creating: "正在提交训练任务",
	"create-unknown": "创建结果待核对，未重复提交",
	monitor: "已创建，正在查询训练状态",
	"cancel-ready": "已创建，准备请求取消",
	"cancel-sending": "正在发出取消请求",
	"cancel-wait": "正在等待可取消状态",
	"cancel-requested": "已请求取消，正在等待百炼确认",
	"cancel-unknown": "取消未确认，正在查询百炼状态",
	canceled: "已确认取消",
	ended: "任务已进入终态",
	rejected: "百炼拒绝创建训练任务",
};

function hyperValue(field: TrainingParam, value: string) {
	const number = Number(value);
	const mismatch = field.values?.length
		? !field.values.includes(value)
		: (field.min !== undefined && number < field.min) || (field.max !== undefined && number > field.max);
	const steps = field.step && field.min !== undefined ? (number - field.min) / field.step : 0;
	if (!value.trim() || !Number.isFinite(number) || mismatch || Math.abs(steps - Math.round(steps)) > 1e-8) {
		throw new KitError("invalid_request", `训练参数 ${field.name} 不符合当前模型的取值范围`);
	}
	if (field.name === "learning_rate") {
		if (number <= 0) throw new KitError("invalid_request", "学习率须为正数");
		return value;
	}
	return number;
}

function trainingHyper(draft: McpTrainingDraft, params: TrainingParam[]) {
	const fields = new Map(params.map((field) => [field.name, field]));
	const raw = { ...draft.hyper, ...(draft.demo ? { n_epochs: "1", batch_size: "8", max_length: "500" } : {}) };
	const hyper: Record<string, string | number> = {};
	for (const [name, value] of Object.entries(raw)) {
		const field = fields.get(name);
		if (!field?.editable) throw new KitError("invalid_request", `训练参数 ${name} 不可设置`);
		hyper[name] = hyperValue(field, value);
	}
	for (const name of ["n_epochs", "batch_size", "max_length"]) {
		const field = fields.get(name);
		if (!field) throw new KitError("provider_error", "百炼未返回完整的必要训练参数");
		hyper[name] ??= hyperValue(field, field.defaultValue);
	}
	return hyper;
}

@Injectable()
export class McpTrainingService implements OnModuleInit, OnModuleDestroy {
	private readonly plans = new Map<string, Plan>();
	private readonly workers = new Set<string>();
	private readonly shutdown = new AbortController();

	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(ConfirmGate) private readonly gate: ConfirmGate,
		@Inject(OperationService) private readonly operations: OperationService,
	) {}

	async onModuleInit() {
		if (!this.config.mcpApps?.some((binding) => binding.kind === "training")) return;
		for (const operation of await this.operations.activeByKind(ACTION)) this.start(operation);
	}

	onModuleDestroy() {
		this.shutdown.abort();
	}

	private api() {
		if (!this.config.bailian || !this.config.mcpTrainingFiles?.size)
			throw new KitError("forbidden", "未配置本工作空间的训练数据集");
		return new TrainingApi(this.config.bailian);
	}

	private operationId(subject: string, scope: string) {
		return `train_${createHash("sha256")
			.update(JSON.stringify([subject, scope]))
			.digest("hex")
			.slice(0, 24)}`;
	}

	private view(operation: OperationView | null) {
		if (!operation) return null;
		const terminal = operation.status === "succeeded" || operation.status === "failed";
		return {
			id: operation.operation_id,
			phase: operation.phase,
			terminal,
			label:
				operation.phase === "rejected" && operation.error
					? operation.error
					: (descriptions[operation.phase ?? ""] ?? "正在准备训练"),
			receipt: ReceiptSchema.parse(operation.result),
		};
	}

	private async preview(args: unknown, signal: AbortSignal) {
		const parsed = McpTrainingDraftSchema.safeParse(args);
		if (!parsed.success) throw new KitError("invalid_request", "请选择训练文件并填写有效参数");
		const draft = parsed.data;
		const allowed = this.config.mcpTrainingFiles ?? new Set<string>();
		if (!allowed.has(draft.trainingFile) || (draft.validationFile && !allowed.has(draft.validationFile)))
			throw new KitError("forbidden", "此调优文件未授权给当前面板");
		if (draft.trainingFile === draft.validationFile) throw new KitError("invalid_request", "独立验证集需与训练集不同");
		if (draft.demo && (draft.model !== DEFAULT_MODEL || draft.validationFile))
			throw new KitError("invalid_request", "自动取消验收使用 Qwen3-4B 和自动切分");
		const api = this.api();
		const ids = new Set([draft.trainingFile, ...(draft.validationFile ? [draft.validationFile] : [])]);
		const [params, files] = await Promise.all([api.params(draft.model, signal), api.files(ids, signal)]);
		if (files.length !== ids.size) throw new KitError("invalid_request", "调优文件在当前业务空间不可用");
		const dataset = (fileId: string) => ({ data_source_type: "file_id", file_id: fileId });
		const payload = {
			model: draft.model,
			training_type: "efficient_sft",
			training_datasets: [dataset(draft.trainingFile)],
			...(draft.validationFile ? { validation_datasets: [dataset(draft.validationFile)] } : {}),
			hyper_parameters: trainingHyper(draft, params),
		};
		return { draft, workspaceId: api.workspaceId, payload };
	}

	private async plan(subject: string, scope: string, args: unknown, signal: AbortSignal) {
		const operationId = this.operationId(subject, scope);
		if (await this.operations.get(operationId)) throw new KitError("conflict", "此训练面板已有任务，请查看任务状态");
		const details = await this.preview(args, signal);
		for (const [id, plan] of this.plans) if (plan.expiresAt <= Date.now()) this.plans.delete(id);
		if (this.plans.size >= 1000) throw new KitError("rate_limited", "待确认的训练计划过多，请稍后重试");
		const planId = randomUUID();
		const { confirmToken, expiresAt } = await this.gate.issue({ planId, action: ACTION, subject });
		const jobName = `kit-live-${new Date().toISOString().replace(/\D/g, "").slice(0, 12)}-${operationId.slice(-8)}`;
		const payload = { ...details.payload, job_name: jobName };
		this.plans.set(planId, { subject, scope, ...details, payload, jobName, expiresAt });
		return { planId, confirmToken, workspaceId: details.workspaceId, payload, demo: details.draft.demo };
	}

	private async commit(subject: string, scope: string, args: unknown) {
		const parsed = ConfirmSchema.safeParse(args);
		if (!parsed.success) throw new KitError("confirmation_required", "缺少训练计划或确认令牌");
		const { planId, confirmToken } = parsed.data;
		const operationId = this.operationId(subject, scope);
		const plan = this.plans.get(planId);
		if (!plan || plan.subject !== subject || plan.scope !== scope || plan.expiresAt <= Date.now())
			throw new KitError("confirmation_required", "训练计划已失效");
		if (plan.workspaceId !== this.api().workspaceId) throw new KitError("conflict", "工作空间已变化");
		await this.gate.consume({ planId, action: ACTION, subject, token: confirmToken });
		this.plans.delete(planId);
		if (await this.operations.get(operationId)) throw new KitError("conflict", "此训练面板已有任务");
		const receipt: Receipt = {
			workspaceId: plan.workspaceId,
			jobName: plan.jobName,
			demo: plan.draft.demo,
		};
		const operation = await this.operations.create({
			operationId,
			kind: ACTION,
			subject,
			initial: { status: "running", phase: "creating", result: receipt },
		});
		this.start(operation, plan.payload);
		return { operation: this.view(operation) };
	}

	async handle(subject: string, scope: string, name: string, args: unknown, signal: AbortSignal) {
		switch (name) {
			case "training_options": {
				const parsed = z.object({ model: McpTrainingModelSchema }).safeParse(args);
				if (!parsed.success) throw new KitError("invalid_request", "基础模型不受支持");
				const api = this.api();
				const [files, fields] = await Promise.all([
					api.files(this.config.mcpTrainingFiles ?? new Set(), signal),
					api.params(parsed.data.model, signal),
				]);
				return { workspaceId: api.workspaceId, files, fields };
			}
			case "training_preview":
				return this.preview(args, signal);
			case "training_plan":
				return this.plan(subject, scope, args, signal);
			case "training_commit":
				return this.commit(subject, scope, args);
			case "training_status": {
				const operation = await this.operations.get(this.operationId(subject, scope));
				if (operation?.phase === "create-unknown") this.start(operation);
				return { operation: this.view(operation) };
			}
			default:
				throw new KitError("forbidden", "训练工具未开放");
		}
	}

	private start(operation: OperationView, payload?: Record<string, unknown>) {
		const id = operation.operation_id;
		if (this.workers.has(id)) return;
		this.workers.add(id);
		void this.run(operation, payload)
			.catch(() => {
				if (!this.shutdown.signal.aborted) console.error("[kit-server] 训练任务跟踪未完成");
			})
			.finally(() => this.workers.delete(id));
	}

	private async submit(
		api: TrainingApi,
		id: string,
		state: Receipt,
		payload: Record<string, unknown>,
		signal: AbortSignal,
	) {
		try {
			const created = await api.create(payload, signal);
			state.jobId = created.jobId;
			state.status = created.status;
			state.createRequestId = created.requestId;
			return true;
		} catch (error) {
			if (signal.aborted) return false;
			if (error instanceof TrainingApiError && error.httpStatus >= 400 && error.httpStatus < 500) {
				state.createRequestId = error.requestId;
				await this.operations.update(id, { status: "failed", phase: "rejected", result: state, error: error.message });
				return false;
			}
			return true;
		}
	}

	private async reconcile(api: TrainingApi, state: Receipt, signal: AbortSignal) {
		for (let attempt = 0; attempt < 18 && !signal.aborted; attempt++) {
			const found = await api.find(state.jobName, signal).catch(() => undefined);
			if (found?.jobId) {
				state.jobId = found.jobId;
				state.status = found.status;
				return;
			}
			await setTimeout(5000, undefined, { signal });
		}
	}

	private async requestCancel(api: TrainingApi, jobId: string, state: Receipt, signal: AbortSignal) {
		try {
			state.cancelRequestId = await api.cancel(jobId, signal);
			return "cancel-requested";
		} catch (error) {
			if (signal.aborted) return undefined;
			if (error instanceof TrainingApiError) {
				state.cancelRequestId = error.requestId;
				if (error.providerCode === "UnsupportedOperation" && state.status !== "RUNNING") return "cancel-wait";
			}
			return "cancel-unknown";
		}
	}

	private async cancelWhenReady(
		api: TrainingApi,
		id: string,
		jobId: string,
		phase: string,
		state: Receipt,
		save: SaveReceipt,
		signal: AbortSignal,
	) {
		if (phase !== "cancel-ready" && !(phase === "cancel-wait" && state.status === "RUNNING")) return true;
		if (!(await this.operations.claimPhase(id, phase, "cancel-sending"))) return false;
		const next = await this.requestCancel(api, jobId, state, signal);
		if (!next) return false;
		await save(next);
		return true;
	}

	private async refreshReceipt(api: TrainingApi, jobId: string, state: Receipt, signal: AbortSignal) {
		const current = await api.get(jobId, signal).catch(() => undefined);
		if (current?.jobId !== jobId || (state.status === current.status && state.usage === current.usage)) return false;
		state.status = current.status;
		state.usage = current.usage;
		return true;
	}

	private async finish(state: Receipt, save: SaveReceipt) {
		const canceled = state.status === "CANCELED";
		const verified = state.demo ? canceled : state.status === "SUCCEEDED";
		await save(canceled ? "canceled" : "ended", verified ? "succeeded" : "failed");
	}

	private async run(operation: OperationView, payload?: Record<string, unknown>) {
		const api = this.api();
		const signal = this.shutdown.signal;
		const id = operation.operation_id;
		const receipt = ReceiptSchema.safeParse(operation.result);
		if (!receipt.success || receipt.data.workspaceId !== api.workspaceId) return;
		const state = receipt.data;
		let phase = operation.phase ?? "creating";
		const save = async (next: string, status: OperationView["status"] = "running") => {
			phase = next;
			await this.operations.update(id, { phase, status, result: { ...state } });
		};
		if (payload && !(await this.submit(api, id, state, payload, signal))) return;
		if (!state.jobId) {
			await save("create-unknown");
			await this.reconcile(api, state, signal);
		}
		if (!state.jobId) return;
		if (["creating", "create-unknown"].includes(phase)) await save(state.demo ? "cancel-ready" : "monitor");
		if (phase === "cancel-sending") await save("cancel-unknown");
		await this.monitor(api, id, state.jobId, state, () => phase, save, signal);
	}

	private async monitor(
		api: TrainingApi,
		id: string,
		jobId: string,
		state: Receipt,
		getPhase: () => string,
		save: SaveReceipt,
		signal: AbortSignal,
	) {
		while (!signal.aborted && !TERMINAL.has(state.status ?? "")) {
			if (!(await this.cancelWhenReady(api, id, jobId, getPhase(), state, save, signal))) return;
			if (await this.refreshReceipt(api, jobId, state, signal)) await save(getPhase());
			if (!TERMINAL.has(state.status ?? "")) await setTimeout(state.demo ? 2500 : 10_000, undefined, { signal });
		}
		if (!signal.aborted) await this.finish(state, save);
	}
}
