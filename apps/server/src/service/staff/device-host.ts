import type {
	ChannelReview,
	DeviceApplicationHost,
	DeviceTurnRef,
	DirectDeviceAuthority,
} from "@openagentkit/device-sdk/channel";
import type { DeviceSubmission } from "@openagentkit/device-sdk/routing";
import { type DeviceDispatchService, type DeviceJob, isDirectSession } from "@openagentkit/device-server";
import { eventDataOf, KitError, type SessionEvent, threadIdOf } from "@openagentkit/sdk/protocol";
import type { ProviderGateway } from "../../gateway/types.ts";
import type { SessionHistoryService } from "../shared/session/session-history.ts";
import { KitDispatchHost } from "./device-adapter.ts";
import { verifiedDeviceReceipt } from "./device-receipt.ts";
import type { KitSessionService } from "./kit-sessions.ts";

const valid = (v: unknown): v is string =>
	typeof v === "string" && v.trim().length > 0 && v.length <= 512 && !/\p{Cc}/u.test(v);
function allowed(ok: unknown): asserts ok {
	if (!ok) throw new KitError("forbidden", "消息来源、操作身份或会话授权无法核实");
}
function conflict(): never {
	throw new KitError("conflict", "消息、任务或发送状态已变化，请核对原会话");
}
function pending(): never {
	throw new KitError("request_pending", "任务未完成或回传尚待核对", { retryable: true });
}
function afterDeviceReceipt(events: readonly SessionEvent[], current: readonly SessionEvent[], job?: DeviceJob) {
	const calls = current.filter((e) => e.type === "function_call");
	if (!job && !calls.length) return current;
	if (job?.state !== "delivered" || !job.outputEventId || !job.resultDigest) pending();
	const [call] = calls;
	if (!call || calls.length !== 1 || call.event_id !== job.requestEventId || eventDataOf(call)?.call_id !== job.callId)
		conflict();
	const receipt = verifiedDeviceReceipt(events, job);
	if (!receipt || receipt.event_id !== job.outputEventId || current.indexOf(receipt) <= current.indexOf(call))
		conflict();
	return current.slice(current.indexOf(receipt) + 1);
}

function replyText(events: readonly SessionEvent[], entry: DeviceTurnRef, job?: DeviceJob) {
	const userIndex = events.findLastIndex((e) => e.type === "message" && e.role === "user" && !threadIdOf(e));
	const user = events[userIndex];
	if (
		!user ||
		user.event_id !== entry.turnEventId ||
		events.filter((e) => e.event_id === entry.turnEventId).length !== 1
	)
		conflict();
	const current = events.slice(userIndex + 1);
	if (current.some((e) => e.type === "interrupt" || e.type === "error")) conflict();
	const answer = afterDeviceReceipt(events, current, job).findLast(
		(e) => e.type === "message" && e.role === "assistant" && !threadIdOf(e),
	);
	if (
		!answer?.event_id ||
		answer.is_error ||
		answer.metadata?.is_error ||
		(answer.metadata?.event_status != null && answer.metadata.event_status !== "completed")
	)
		pending();
	const text = answer.content?.map((b) => (b.type === "text" ? b.text : "")).join("");
	if (!text?.trim()) pending();
	return text;
}

function deviceOutcome(events: readonly SessionEvent[], job?: DeviceJob): ChannelReview["outcome"] {
	if (!job?.outputEventId) return "none";
	const event = events.find((e) => e.event_id === job.outputEventId);
	if (!event) return "unknown";
	try {
		const status: unknown = JSON.parse(String(eventDataOf(event)?.output))?.result?.status;
		if (status === "done" && !event.is_error && !event.metadata?.is_error && !eventDataOf(event)?.is_error)
			return status;
		if (status === "failed" || status === "cancelled") return status;
	} catch {
		return "unknown";
	}
	return "unknown";
}

/** 固定成员的受信服务端入口。消息来源、接手、发送意图和投递状态由业务宿主持有。 */
export class DeviceHost implements DeviceApplicationHost {
	constructor(
		private readonly binding: Readonly<{ owner: string; workspace: string }>,
		private readonly dispatch: Pick<
			DeviceDispatchService,
			| "devices"
			| "locate"
			| "submit"
			| "jobForTurn"
			| "cancelTurn"
			| "recoverSubmission"
			| "acceptedHash"
			| "isCancelled"
			| "bindDirect"
			| "directResult"
		>,
		private readonly history: Pick<SessionHistoryService, "readSessionHistory">,
		private readonly gateway: Pick<ProviderGateway, "getSession" | "getLocalTools">,
		private readonly sessions: Pick<
			KitSessionService,
			"create" | "requireSession" | "requireActiveDeviceMember" | "interrupt"
		>,
	) {
		allowed(valid(binding.owner) && valid(binding.workspace));
		this.binding = Object.freeze({ owner: binding.owner, workspace: binding.workspace });
	}

	private directBound = false;
	bindDirect(authority: DirectDeviceAuthority) {
		const submit = this.dispatch.bindDirect(this.binding.owner, this.binding.workspace, authority);
		this.directBound = true;
		return submit;
	}
	private async requireTurn(turn: DeviceTurnRef) {
		if (!isDirectSession(turn.sessionId)) return this.authorize(turn.sessionId);
		allowed(this.directBound);
		await this.sessions.requireActiveDeviceMember(this.binding.owner);
		return this.binding;
	}
	async openSession(agentSlug: string) {
		await this.sessions.requireActiveDeviceMember(this.binding.owner);
		return (await this.sessions.create(this.binding.owner, { agent_slug: agentSlug })).session_id;
	}
	async devices() {
		await this.sessions.requireActiveDeviceMember(this.binding.owner);
		return this.dispatch.devices(this.binding.owner);
	}
	async locate(path: string) {
		return this.dispatch.locate(this.binding.owner, path);
	}
	async verifyResult(turn: DeviceTurnRef, jobId: string, deviceId: string, expected: string) {
		const job = await this.job(turn);
		if (
			!job ||
			job.jobId !== jobId ||
			job.deviceId !== deviceId ||
			job.state !== "delivered" ||
			job.resultStatus !== "done" ||
			!valid(expected)
		)
			return false;
		if (isDirectSession(turn.sessionId))
			return this.dispatch.directResult(job, this.binding.workspace).text.includes(expected);
		const events = await this.history.readSessionHistory(turn.sessionId);
		const receipt = verifiedDeviceReceipt(events, job);
		if (!receipt || receipt.event_id !== job.outputEventId || deviceOutcome(events, job) !== "done") return false;
		const hash = this.dispatch.acceptedHash(this.binding.owner, turn);
		if (!KitDispatchHost.matchesMessage(events, turn, hash)) return false;
		await this.authorize(turn.sessionId);
		const result: unknown = JSON.parse(String(eventDataOf(receipt)?.output)).result?.text;
		return typeof result === "string" && result.includes(expected);
	}
	async status(turn: DeviceTurnRef) {
		const job = await this.job(turn);
		if (!job) return;
		const { jobId, deviceId, agent, state, write } = job;
		return { jobId, deviceId, agent, state, write };
	}
	async authorize(sessionId: string) {
		const { owner } = this.binding;
		allowed(valid(sessionId));
		await KitDispatchHost.authorizeSession(this.sessions, owner, sessionId, "member-first");
		return { ...this.binding };
	}

	private submission(input: DeviceSubmission): DeviceSubmission {
		const { sessionId, text, clientMessageId, agent, previousJobId, deviceId } = input;
		allowed(valid(sessionId) && valid(clientMessageId) && clientMessageId.length <= 128);
		return { sessionId, text, clientMessageId, agent, previousJobId, deviceId, channel: true };
	}

	async submit(input: DeviceSubmission, onRejectedBeforeSend: () => void) {
		return this.dispatch.submit(this.binding.owner, this.submission(input), onRejectedBeforeSend);
	}

	async recover(input: DeviceSubmission, includeClosed = false) {
		const { owner } = await this.authorize(input.sessionId);
		return this.dispatch.recoverSubmission(owner, this.submission(input), includeClosed);
	}

	private async job(turn: DeviceTurnRef) {
		await this.requireTurn(turn);
		return this.dispatch.jobForTurn(this.binding.owner, turn);
	}

	async preview(turn: DeviceTurnRef) {
		const job = await this.job(turn);
		if (!job && this.dispatch.isCancelled(this.binding.owner, turn))
			return { text: "原设备授权已失效或目标不可用，请核对后重新指定。", outcome: "cancelled" as const };
		if (isDirectSession(turn.sessionId)) {
			if (job?.state !== "delivered") pending();
			const result = this.dispatch.directResult(job, this.binding.workspace);
			return { text: result.text, jobId: job.jobId, outcome: result.status };
		}
		const events = await this.history.readSessionHistory(turn.sessionId);
		const status = await this.gateway.getSession(turn.sessionId);
		const tools = await this.gateway.getLocalTools(turn.sessionId);
		if (!tools.deviceAgent) conflict();
		if (
			status?.status !== "idle" ||
			status.stop_reason?.type !== "end_turn" ||
			tools.requiresAction ||
			tools.status !== "idle"
		)
			pending();
		const text = replyText(events, turn, job);
		await this.authorize(turn.sessionId);
		if (!KitDispatchHost.matchesMessage(events, turn, this.dispatch.acceptedHash(this.binding.owner, turn))) conflict();
		return { text, jobId: job?.jobId, outcome: deviceOutcome(events, job) };
	}

	async cancelUnstarted(turn: DeviceTurnRef) {
		return this.stop(turn, true);
	}
	async cancel(turn: DeviceTurnRef) {
		return this.stop(turn, false);
	}
	private async stop(turn: DeviceTurnRef, beforeStartOnly: boolean) {
		const { owner } = await this.requireTurn(turn);
		// 先在设备侧库撤销整个轮次。即使 MA 还没有回显用户消息，也不能再发现并派发该轮。
		const outcome = this.dispatch.cancelTurn(owner, turn, beforeStartOnly);
		if (outcome === "completed") return "completed" as const;
		if (!outcome || isDirectSession(turn.sessionId)) return;
		const events = await this.history.readSessionHistory(turn.sessionId);
		const latest = events.findLast((e) => e.role === "user" && e.type === "message" && !threadIdOf(e));
		if (!latest || latest.event_id !== turn.turnEventId) return;
		const text = latest.content?.map((b) => (b.type === "text" ? b.text : "")).join("");
		if (!text) return;
		try {
			if (JSON.parse(text.split("\n").at(-1)!).round !== turn.round) return;
		} catch {
			return;
		}
		const state = await this.gateway.getLocalTools(turn.sessionId);
		if (state.deviceAgent && (state.requiresAction || state.status === "running")) {
			await this.authorize(turn.sessionId);
			await this.sessions.interrupt(this.binding.owner, turn.sessionId);
		}
	}
}
