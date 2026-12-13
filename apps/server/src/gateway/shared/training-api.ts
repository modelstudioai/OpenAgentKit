import { KitError } from "@openagentkit/sdk/protocol";
import type { BailianCredentials } from "../../config.ts";

export interface TrainingDataset {
	id: string;
	name: string;
}

export interface TrainingParam {
	name: string;
	defaultValue: string;
	editable: boolean;
	advanced: boolean;
	min?: number;
	max?: number;
	step?: number;
	values?: string[];
}

export interface TrainingReceipt {
	jobId?: string;
	status?: string;
	requestId?: string;
	usage?: number;
}

export class TrainingApiError extends KitError {
	constructor(
		readonly httpStatus: number,
		readonly providerCode: string,
		readonly requestId?: string,
	) {
		const hint = providerCode ? `（${providerCode}）` : "";
		super("provider_error", `百炼训练接口返回 HTTP ${httpStatus}${hint}`);
	}
}

const fields = new Set([
	"n_epochs",
	"batch_size",
	"learning_rate",
	"max_length",
	"lora_rank",
	"lora_alpha",
	"lora_dropout",
]);
const metric = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const integerString = (value: unknown): string | undefined =>
	(typeof value === "string" || typeof value === "number") && String(value).length <= 64 ? String(value) : undefined;
const object = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const identifier = (value: unknown) =>
	typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : undefined;

export class TrainingApi {
	readonly workspaceId: string;

	constructor(private readonly credentials: BailianCredentials) {
		const workspace = credentials.workspaceId;
		if (!workspace || !/^ws[-_][a-z0-9]+$/i.test(workspace)) {
			throw new KitError("forbidden", "训练面板需要配置百炼北京工作空间");
		}
		this.workspaceId = workspace;
	}

	private async request(path: string, signal: AbortSignal, method = "GET", input?: Record<string, unknown>) {
		const response = await fetch(`https://${this.workspaceId}.cn-beijing.maas.aliyuncs.com/api/v1${path}`, {
			method,
			redirect: "error",
			headers: {
				Authorization: `Bearer ${this.credentials.apiKey}`,
				"X-DashScope-WorkSpace": this.workspaceId,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			signal: AbortSignal.any([signal, AbortSignal.timeout(9_000)]),
			...(input ? { body: JSON.stringify(input) } : {}),
		}).catch(() => {
			throw new KitError("provider_error", "百炼训练接口暂时无法访问");
		});
		const raw = object(await response.json().catch(() => null));
		const requestId = identifier(raw.request_id ?? response.headers.get("x-request-id"));
		const code = identifier(raw.code) ?? "";
		if (!response.ok || code) throw new TrainingApiError(response.status, code, requestId);
		return { raw, output: object(raw.output ?? raw.data ?? raw), requestId };
	}

	private assertWorkspace(value: unknown) {
		const workspace = object(value).workspace_id;
		if (workspace && workspace !== this.workspaceId) throw new KitError("provider_error", "百炼返回的业务空间不匹配");
	}

	async files(ids: ReadonlySet<string>, signal: AbortSignal): Promise<TrainingDataset[]> {
		if (!ids.size) return [];
		const files = await Promise.all(
			[...ids].map(async (id) => {
				const { output } = await this.request(`/files/${encodeURIComponent(id)}`, signal);
				const file = object(output.file ?? output);
				this.assertWorkspace(file);
				if (file.file_id !== id || file.purpose !== "fine-tune") return undefined;
				return { id, name: typeof file.name === "string" ? file.name.slice(0, 180) : id };
			}),
		);
		return files.filter((file): file is TrainingDataset => Boolean(file));
	}

	async params(model: string, signal: AbortSignal): Promise<TrainingParam[]> {
		const query = new URLSearchParams({ input_model: model, training_type: "efficient_sft", param_type: "hyper" });
		const { output } = await this.request(`/fine-tunes/fine-tunes-params?${query}`, signal);
		if (!Array.isArray(output.hyper_params)) throw new KitError("provider_error", "百炼未返回模型参数配置");
		return output.hyper_params.flatMap((value: unknown) => {
			const item = object(value);
			const name = identifier(item.name);
			const defaultValue = integerString(item.defaultValue);
			if (!name || !fields.has(name) || defaultValue === undefined) return [];
			const range = Array.isArray(item.data_range) ? item.data_range : [];
			const bounds = range.map((edge) => Number(edge));
			const values = Array.isArray(item.support_values)
				? (item.support_values.map(integerString).filter(Boolean) as string[])
				: undefined;
			return [
				{
					name,
					defaultValue,
					editable: item.editable !== false,
					advanced: item.is_advanced_parameter === true,
					min: metric(bounds[0]),
					max: metric(bounds[1]),
					step: metric(item.step),
					values,
				},
			];
		});
	}

	private receipt(output: Record<string, unknown>, requestId?: string): TrainingReceipt {
		this.assertWorkspace(output);
		return {
			jobId: identifier(output.job_id),
			status: identifier(output.status)?.toUpperCase(),
			requestId,
			usage: metric(output.usage),
		};
	}

	async create(payload: Record<string, unknown>, signal: AbortSignal) {
		const { output, requestId } = await this.request("/fine-tunes", signal, "POST", payload);
		return this.receipt(output, requestId);
	}

	async get(id: string, signal: AbortSignal) {
		const { output, requestId } = await this.request(`/fine-tunes/${encodeURIComponent(id)}`, signal);
		return this.receipt(output, requestId);
	}

	async cancel(id: string, signal: AbortSignal) {
		const { output, requestId } = await this.request(`/fine-tunes/${encodeURIComponent(id)}/cancel`, signal, "POST");
		this.assertWorkspace(output);
		return requestId;
	}

	async find(jobName: string, signal: AbortSignal) {
		const { output, requestId } = await this.request("/fine-tunes?page_no=1&page_size=100", signal);
		const jobs = Array.isArray(output.jobs) ? output.jobs.map(object) : [];
		const job = jobs.find((item) => item.job_name === jobName);
		return job ? this.receipt(job, requestId) : undefined;
	}
}
