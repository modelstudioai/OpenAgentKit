import { createHash } from "node:crypto";
import type { DeviceTurnRef } from "@openagentkit/device-sdk/channel";
import type {
	DeviceDispatchHost,
	DeviceJob,
	DeviceOutput,
	DeviceRequest,
	DeviceResult,
	DeviceTurn,
	SubmissionKey,
} from "@openagentkit/device-server";
import {
	eventDataOf,
	KitError,
	localAgentToolResult,
	pendingLocalAgentRequest,
	type SessionEvent,
	threadIdOf,
} from "@openagentkit/sdk/protocol";
import type { ProviderGateway } from "../../gateway/types.ts";
import type { SessionHistoryService } from "../shared/session/session-history.ts";
import type { UsageAccountingService } from "../shared/usage/usage-accounting.ts";
import { verifiedDeviceReceipt } from "./device-receipt.ts";
import type { KitSessionService } from "./kit-sessions.ts";

const conflict = () => new KitError("conflict", "设备作业或原会话待办已变化，请核对任务状态");
const promptDigest = (text: string) => createHash("sha256").update(text).digest("hex");

function matchesMessage(events: SessionEvent[], ref: DeviceTurnRef, hash?: string, request?: string) {
	const matches = events.filter((e) => e.event_id === ref.turnEventId);
	const [user] = matches;
	if (matches.length !== 1 || !user || user.role !== "user" || user.type !== "message" || threadIdOf(user))
		return false;
	const meta = user.metadata;
	if (user.is_error || meta?.is_error || (meta?.event_status && meta.event_status !== "completed")) return false;
	if (meta?.thread_id && meta.session_thread_id && meta.thread_id !== meta.session_thread_id) return false;
	const text = user.content?.map((b) => (b.type === "text" ? b.text : "")).join("");
	if (!text || (hash && promptDigest(text) !== hash)) return false;
	try {
		const payload = JSON.parse(text.split("\n").at(-1)!);
		return payload?.round === ref.round && (request === undefined || payload.request === request);
	} catch {
		return false;
	}
}

/** MA 会话历史、成员鉴权及请求和结果的唯一提交均由 Kit 持有。 */
export class KitDispatchHost implements DeviceDispatchHost {
	constructor(
		private readonly sessions: KitSessionService,
		private readonly gateway: ProviderGateway,
		private readonly history: SessionHistoryService,
		private readonly accounting: Pick<UsageAccountingService, "request">,
	) {}
	static matchesMessage = matchesMessage;
	async requireActive(owner: string) {
		await this.sessions.requireActiveDeviceMember(owner);
	}
	/** 渠道入口先验证本人，调度路径在读取会话权限后复核成员状态。两条路径都不缓存授权。 */
	static async authorizeSession(
		sessions: Pick<KitSessionService, "requireSession" | "requireActiveDeviceMember">,
		owner: string,
		session: string,
		order: "member-first" | "session-first",
	) {
		if (order === "member-first") await sessions.requireActiveDeviceMember(owner);
		const row = await sessions.requireSession(owner, session);
		if (row.status === "archived" || row.access.permission !== "use") throw new KitError("forbidden", "会话已不可执行");
		if (order !== "member-first") await sessions.requireActiveDeviceMember(owner);
	}
	authorize(owner: string, session: string) {
		return KitDispatchHost.authorizeSession(this.sessions, owner, session, "session-first");
	}
	async readyToSend(sessionId: string) {
		const snapshot = await this.gateway.getLocalTools(sessionId);
		if (!snapshot.deviceAgent) throw new KitError("invalid_request", "请使用独立的本机 Agent 委派会话");
		if (snapshot.requiresAction || snapshot.status !== "idle") throw conflict();
	}

	async send(owner: string, sessionId: string, text: string, clientMessageId: string, beforeSend: () => void) {
		const sent = await this.sessions.send(owner, sessionId, { text, client_message_id: clientMessageId }, beforeSend);
		const [eventId] = sent.event_ids;
		if (!eventId || sent.event_ids.length !== 1) throw conflict();
		return eventId;
	}
	private async originalReceipt({ owner, sessionId, clientMessageId }: SubmissionKey, hash?: string) {
		const key = `message:${clientMessageId}`;
		const row = await this.accounting.request(sessionId, key);
		if (
			!row ||
			row.member_id !== owner ||
			row.session_id !== sessionId ||
			row.request_key !== key ||
			!row.event_ids ||
			!["accepted", "settled"].includes(row.status)
		)
			return;

		if (hash && hash !== row.request_hash) return;
		try {
			const ids: unknown = JSON.parse(row.event_ids);
			if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" || !ids[0]) return;
			return { turnEventId: ids[0] as string, hash: row.request_hash };
		} catch {
			return;
		}
	}

	async recoverSubmission(entry: SubmissionKey, expectedHash?: string, request?: string) {
		const { owner, sessionId, round } = entry;
		const receipt = await this.originalReceipt(entry, expectedHash);
		if (!receipt) return;
		const { turnEventId, hash } = receipt;
		await this.authorize(owner, sessionId);
		const events = await this.history.readSessionHistory(sessionId);
		if (!matchesMessage(events, { round, sessionId, turnEventId }, hash, request)) return;
		await this.authorize(owner, sessionId);
		return turnEventId;
	}
	async discover(turn: DeviceTurn): Promise<DeviceRequest | "ended" | undefined> {
		const { sessionId } = turn;
		const state = await this.gateway.getLocalTools(sessionId);
		if (!state.deviceAgent) {
			return "ended";
		}
		if (state.status !== "idle") return;
		const events = await this.history.readSessionHistory(sessionId);
		if (!events.some((e) => e.event_id === turn.turnEventId)) return;
		if (!state.requiresAction) {
			if (
				events
					.slice(events.findIndex((e) => e.event_id === turn.turnEventId) + 1)
					.some((e) => e.type === "interrupt" || e.type === "error" || (e.role === "assistant" && e.type === "message"))
			)
				return "ended";
			return;
		}
		return pendingLocalAgentRequest(turn, events, state.pendingIds);
	}
	async verify(job: DeviceJob): Promise<DeviceRequest | "ended" | undefined> {
		const { sessionId } = job;
		const [events, state] = await Promise.all([
			this.history.readSessionHistory(sessionId),
			this.gateway.getLocalTools(sessionId),
		]);
		const req = pendingLocalAgentRequest(
			{ round: job.round, turnEventId: job.turnEventId, targets: [{ target: job.target, writable: job.write }] },
			events,
			state.pendingIds,
		);
		if (!state.deviceAgent || !state.requiresAction || state.status !== "idle" || !req) {
			const at = events.findIndex((e) => e.event_id === job.turnEventId);
			const ended =
				at >= 0 &&
				events
					.slice(at + 1)
					.some(
						(e) =>
							e.type === "interrupt" ||
							e.type === "error" ||
							(e.type === "message" && e.role === "user") ||
							(e.type === "function_call_output" && eventDataOf(e)?.call_id === job.callId) ||
							(e.type === "session_status" &&
								eventDataOf(e)?.session_status === "idle" &&
								(eventDataOf(e)?.stop_reason as { type?: string } | undefined)?.type === "end_turn"),
					);
			// 详情的短暂无待办不足以证明过期。缺少肯定证据时拒绝本次操作并等待对账。
			if (ended || req || !state.deviceAgent || state.status === "failed") return "ended";
			return;
		}

		return req;
	}
	async interrupt(owner: string, sessionId: string) {
		await this.sessions.interrupt(owner, sessionId);
	}
	async interruptPending(turn: DeviceTurn, beforeInterrupt: () => Promise<void>) {
		await this.sessions.interrupt(turn.owner, turn.sessionId, beforeInterrupt);
	}
	async receipt(job: DeviceJob) {
		const events = await this.history.readSessionHistory(job.sessionId);
		return verifiedDeviceReceipt(events, job)?.event_id;
	}
	encode(row: DeviceJob, { status, text }: DeviceResult) {
		const result = localAgentToolResult(
			{
				requestEventId: row.requestEventId,
				callId: row.callId,
				threadId: row.threadId,
				task: { round: row.round, target: row.target, objective: "device", write: row.write },
			},
			{ status, text },
		);
		const output = result.content[0]?.data.output;
		if (!output) throw conflict();
		return { output, is_error: result.is_error };
	}

	async submitResult(
		job: DeviceJob,
		{ output, is_error }: DeviceOutput,
		validate: () => Promise<void>,
		reserve: () => boolean,
	) {
		await this.sessions.submitDeviceResult(
			job.owner,
			job.sessionId,
			{
				call_id: job.callId,
				request_event_id: job.requestEventId,
				session_thread_id: job.threadId,
				output,
				is_error,
			},
			validate,
			reserve,
		);
	}
}
