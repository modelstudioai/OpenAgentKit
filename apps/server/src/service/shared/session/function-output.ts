import { channel } from "node:diagnostics_channel";
import { setTimeout as delay } from "node:timers/promises";
import { KitError } from "@openagentkit/sdk/protocol";
import { GatewaySendRejectedError } from "../../../gateway/shared/send-error.ts";
import type { Metrics } from "../../../utils/metrics.ts";

type Kind = "local" | "clarification";
type Phase = "queue" | "match" | "admission" | "before_send" | "provider";
type Outcome = "not_sent" | "accepted" | "rejected" | "unknown";
type Transient = "buffer_changed" | "detail_changed" | "history_behind";
type Conflict =
	| Transient
	| "duplicate"
	| "interrupted"
	| "target_changed"
	| "target_gone"
	| "already_completed"
	| "unknown";
type Observation = {
	pending_count_before?: number;
	pending_count_after?: number;
	buffer_sequence_before?: number;
	buffer_sequence_after?: number;
};

const diagnostics = channel("openagentkit.function-output");
const backoff = [150, 400, 1000];

/** 一次提交共享重查预算。诊断只带枚举与计数，不带身份、参数、答案或工具结果。 */
export class FunctionSubmission {
	phase: Phase = "queue";
	observation: Observation = {};
	private outcome: Outcome = "not_sent";
	private checks = 0;
	private reason?: Conflict;

	constructor(
		private readonly kind: Kind,
		private readonly signal: AbortSignal,
		private readonly metrics?: Metrics,
	) {}

	private details(reason: string) {
		return {
			kind: this.kind,
			phase: this.phase,
			reason,
			submission_state: this.outcome,
			recheck_count: this.checks,
			...this.observation,
		};
	}

	private record(event: "queued" | "recheck" | "result", reason: string, provider_status?: number) {
		diagnostics.publish({ event, ...this.details(reason), provider_status });
		this.metrics?.count("kit_function_output_total", {
			event,
			kind: this.kind,
			phase: this.phase,
			reason,
			state: this.outcome,
		});
	}

	stop(reason: Conflict): never {
		this.reason = reason;
		if (reason === "unknown") this.outcome = "unknown";
		throw new KitError(
			"conflict",
			reason === "duplicate"
				? "该调用正在回填"
				: reason === "unknown"
					? "回填结果尚未确认，请核对会话历史"
					: "调用已处理或待办已变化，请重新核对",
		);
	}

	checkActive() {
		if (this.signal.aborted) this.stop("interrupted");
	}

	async waitForSnapshot(reason: Transient) {
		this.checkActive();
		const ms = backoff[this.checks];
		if (ms === undefined || this.outcome !== "not_sent") this.stop(reason);
		this.checks++;
		this.record("recheck", reason);
		await delay(ms, undefined, { signal: this.signal }).catch((error: unknown) => {
			this.checkActive();
			throw error;
		});
	}

	async send<T>(send: () => Promise<T>) {
		this.checkActive();
		this.phase = "provider";
		this.outcome = "unknown";
		return send();
	}

	private failed(error: unknown): never {
		const rejected = error instanceof GatewaySendRejectedError;
		if (rejected) this.outcome = "rejected";
		const reason =
			this.reason ?? (rejected ? "provider_rejected" : this.outcome === "unknown" ? "unknown" : "verification_failed");
		const providerStatus = rejected ? (error.details as { provider_status: number }).provider_status : undefined;
		this.record("result", reason, providerStatus);
		if (!(error instanceof KitError) || (error.code !== "conflict" && !rejected)) throw error;
		throw new KitError(error.code, error.message, {
			retryable: error.retryable,
			status: error.status,
			messageKey: error.messageKey,
			messageParams: error.messageParams,
			details: { ...(typeof error.details === "object" ? error.details : {}), ...this.details(reason) },
		});
	}

	async run<T>(prior: Promise<void> | undefined, work: () => Promise<T>) {
		try {
			if (prior) {
				this.record("queued", "waiting");
				await prior;
			}
			this.checkActive();
			const result = await work();
			this.outcome = "accepted";
			this.record("result", "accepted");
			return result;
		} catch (error) {
			return this.failed(error);
		}
	}
}

/** 仅串行同会话的回填，等待用户回答和本机执行均在队列外。 */
export class FunctionOutputQueue {
	private readonly tails = new Map<string, Promise<void>>();
	private readonly sending = new Set<string>();
	private readonly signals = new Map<string, AbortController>();
	private readonly stopping = new Map<string, number>();

	constructor(private readonly metrics?: Metrics) {}

	async interrupt(id: string, send: () => Promise<unknown>) {
		this.stopping.set(id, (this.stopping.get(id) ?? 0) + 1);
		this.signals.get(id)?.abort();
		try {
			await send();
		} finally {
			const left = (this.stopping.get(id) ?? 1) - 1;
			if (left) this.stopping.set(id, left);
			else this.stopping.delete(id);
		}
	}

	async run<T>(id: string, key: string, kind: Kind, work: (attempt: FunctionSubmission) => Promise<T>) {
		const controller = this.signals.get(id) ?? new AbortController();
		const attempt = new FunctionSubmission(kind, controller.signal, this.metrics);
		if (this.sending.has(key) || this.stopping.has(id)) {
			return attempt.run(undefined, async () => attempt.stop(this.stopping.has(id) ? "interrupted" : "duplicate"));
		}
		this.sending.add(key);
		this.signals.set(id, controller);
		const prior = this.tails.get(id);
		let resolve!: () => void;
		const promise = new Promise<void>((done) => {
			resolve = done;
		});
		this.tails.set(id, promise);
		try {
			return await attempt.run(prior, () => work(attempt));
		} finally {
			this.sending.delete(key);
			if (this.tails.get(id) === promise) {
				this.tails.delete(id);
				this.signals.delete(id);
			}
			resolve();
		}
	}
}
