import { isDeepStrictEqual } from "node:util";
import {
	KitError,
	restrictApprovals,
	type ToolApproval,
	type ToolApprovalDecision,
	type ToolApprovalsResponse,
} from "@openagentkit/sdk/protocol";
import { GatewaySendRejectedError } from "../../../gateway/shared/send-error.ts";
import type { ProviderGateway } from "../../../gateway/types.ts";
import type { EventBufferRegistry } from "../../../utils/event-buffer.ts";
import type { SessionHistoryService } from "./session-history.ts";
import { WriteApprovalProof } from "./write-approval-proof.ts";

type Admit = (
	sessionId: string,
	decision: ToolApprovalDecision,
	send: () => Promise<{ event_ids: string[] }>,
	authorize?: () => Promise<void>,
	requestEventId?: string,
) => Promise<{ event_ids: string[] }>;

function approvalKey(sessionId: string, request: ToolApproval) {
	return JSON.stringify([sessionId, request.batch_id, request.call_id, request.request_event_id]);
}

/** 单进程审批互斥与结果不明保护；事件正文仍只在内存且以 Provider 为权威。 */
export class ToolApprovalService {
	private readonly active = new Set<string>();
	private readonly submitted = new Map<string, "submitted" | "uncertain">();

	constructor(
		private readonly gateway: ProviderGateway,
		private readonly history: SessionHistoryService,
		private readonly buffers: EventBufferRegistry,
		private readonly admit?: Admit,
		private readonly proof = new WriteApprovalProof(),
	) {}

	async list(sessionId: string) {
		return (await this.state(sessionId, true)).current;
	}

	async respond(sessionId: string, decision: ToolApprovalDecision, authorize?: () => Promise<void>) {
		// 请求身份要从 Provider 读回。查询期间先按会话、批次和调用互斥，不信任客户端自报的身份。
		const lock = JSON.stringify([sessionId, decision.batch_id, decision.call_id]);
		if (this.active.has(lock)) throw new KitError("conflict", "审批正在提交，请刷新");
		this.active.add(lock);
		try {
			await authorize?.();
			const snapshot = await this.state(sessionId, false, decision.result === "deny");
			const request = this.pending(snapshot.current, decision);
			const key = approvalKey(sessionId, request);
			const { request_event_id: _expected, ...input } = decision;
			const send = async () => {
				try {
					const result = await this.gateway.respondToolApproval(sessionId, {
						...input,
						...(request.session_thread_id ? { session_thread_id: request.session_thread_id } : {}),
					});
					this.submitted.set(key, "submitted");
					return result;
				} catch (error) {
					if (error instanceof GatewaySendRejectedError) throw error;
					this.submitted.set(key, "uncertain");
					throw new KitError("provider_error", "审批结果尚不确定，请先刷新查询；不会自动重发", { retryable: false });
				}
			};
			const recheck = async () => {
				await authorize?.();
				if (!snapshot.unchanged()) throw new KitError("conflict", "审批期间会话已变化，请刷新核对");
				if (input.result === "allow" && snapshot.current.write_target && !snapshot.inboxRead) {
					await this.verifyPolicy(sessionId);
				}
				// 即使未限制写入位置，等待授权期间也可能换轮或复用同名批次。
				const { current: latest } = await this.state(sessionId, false, input.result === "deny");
				const same = latest.requests.find((item) => item.batch_id === input.batch_id && item.call_id === input.call_id);
				if (
					!snapshot.unchanged() ||
					!isDeepStrictEqual(same, request) ||
					!isDeepStrictEqual(latest.write_target, snapshot.current.write_target)
				)
					throw new KitError("conflict", "审批请求或参数已变化，请重新核对");
			};
			if (this.admit) return await this.admit(sessionId, input, send, recheck, request.request_event_id ?? undefined);
			await recheck();
			return await send();
		} finally {
			this.active.delete(lock);
		}
	}

	private pending(current: ToolApprovalsResponse, decision: ToolApprovalDecision) {
		const request = current.requests.find(
			(item) => item.batch_id === decision.batch_id && item.call_id === decision.call_id,
		);
		if (
			!current.requires_action ||
			current.batch_id !== decision.batch_id ||
			!current.pending_call_ids.includes(decision.call_id) ||
			!request?.actionable ||
			(decision.request_event_id && decision.request_event_id !== request.request_event_id)
		)
			throw new KitError("conflict", "审批已过期、已处理或暂不支持，请刷新");
		if (decision.result === "allow" && request.write_blocked)
			throw new KitError("forbidden", "云端请求与本轮写入限制冲突，只能拒绝或停止本轮");
		return request;
	}

	private async verifyPolicy(sessionId: string) {
		const policy = await this.gateway.getLocalTools(sessionId);
		if (
			policy.mode !== "preset" ||
			policy.writeProtection !== "approval" ||
			policy.status !== "idle" ||
			!policy.requiresAction ||
			policy.pendingIds.length
		)
			throw new KitError("conflict", "无法核实本轮云端写入限制，请刷新核对");
	}

	private clearInactive(sessionId: string, current: ToolApprovalsResponse) {
		const keys = new Set(current.requests.map((request) => approvalKey(sessionId, request)));
		for (const key of this.submitted.keys()) {
			const [owner] = JSON.parse(key) as [string];
			if (owner === sessionId && !keys.has(key)) this.submitted.delete(key);
		}
	}

	private async state(sessionId: string, refresh: boolean, deny = false) {
		const unchanged = this.proof.observe(sessionId, this.buffers);
		const { approvals, events, latestStatus } = await this.history.readApprovalSnapshot(sessionId, this.buffers);
		const current = restrictApprovals(approvals, events);
		let inboxRead = false;
		if (!deny && current.requests.some((request) => request.actionable && !request.write_blocked)) {
			const live = this.buffers.get(sessionId)?.events ?? [];
			inboxRead = this.proof.verifiedInboxRead(current, events, live, latestStatus);
			const verified =
				inboxRead ||
				(await this.proof.verifiedApproval(sessionId, current, events, live, latestStatus, async () => {
					const policy = await this.gateway.getLocalTools(sessionId);
					return policy.mode === "preset" && policy.writeProtection === "approval";
				}));
			if (!verified || !unchanged())
				current.requests = current.requests.map((request) => ({ ...request, write_blocked: true }));
		}
		this.clearInactive(sessionId, current);
		for (const request of current.requests) {
			const key = approvalKey(sessionId, request);
			const status = this.submitted.get(key);
			// 明确刷新后仍 pending 的不确定请求，可由用户再次打开确认框决定；禁止后台自动重发。
			if (refresh && status === "uncertain") this.submitted.delete(key);
			else if (status) {
				request.status = status;
				request.actionable = false;
			}
		}
		return { current, unchanged, inboxRead };
	}
}
