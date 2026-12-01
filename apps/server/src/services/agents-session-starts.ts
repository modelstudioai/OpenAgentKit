import { createHash } from "node:crypto";
import { type InitialSessionMessage, KitError, type LocalWorkspaceSelection } from "@openagentkit/sdk/protocol";
import { GatewaySendRejectedError } from "../gateway/send-rejection.ts";
import type { GatewaySessionInfo, ProviderGateway } from "../gateway/types.ts";
import type { AgentsSessionStart, AgentsSessionStartStore } from "../store/agents-session-starts.ts";
import type { SessionIndex } from "../store/sessions.ts";

import type { LocalWorkspaces } from "./local-workspaces.ts";

export type StartAgentsSessionInput = {
	localWorkspace?: LocalWorkspaceSelection;
	memberId: string;
	slug: string;
	agentId?: string;
	title?: string;
	message: InitialSessionMessage;
};

type Admission = Pick<AgentsSessionStart, "admission_month" | "created_at">;
type Reserve = (admission: Admission) => Promise<AgentsSessionStart | undefined>;
type ChargeTurn = (input: {
	subjectId: string;
	agentSlug: string;
	sessionId: string;
	clientMessageId: string;
}) => Promise<void>;
const digest = (input: string) => createHash("sha256").update(input).digest("hex");

export const pendingAgentsStart = () =>
	new KitError("request_pending", "新会话提交结果正在确认，请稍后重试同一条消息", { retryable: true });

export function createAgentsSessionStarts({
	starts,
	gateway,
	sessionIndex,
	admit,
	locked,
	chargeTurn,
	localWorkspaces,
}: {
	localWorkspaces?: Pick<LocalWorkspaces, "prepare">;
	starts: AgentsSessionStartStore;
	gateway: ProviderGateway;
	sessionIndex: SessionIndex;
	admit: (input: StartAgentsSessionInput, reserve: Reserve) => Promise<AgentsSessionStart | undefined>;
	locked: <T>(memberId: string, work: () => Promise<T>) => Promise<T>;
	chargeTurn?: ChargeTurn;
}) {
	async function read(start: AgentsSessionStart, sessionId: string) {
		const row = await sessionIndex.getForSubject(sessionId, start.member_id);
		if (!row) throw new KitError("not_found", "会话不存在");
		return row.summary;
	}

	async function complete(start: AgentsSessionStart, info: GatewaySessionInfo) {
		const charge = {
			sessionId: info.session_id,
			subjectId: start.member_id,
			agentSlug: start.agent_slug,
			clientMessageId: start.client_message_id,
		};
		await starts.complete(start, info.session_id, async () => {
			await sessionIndex.create({
				...charge,
				remoteAgentId: start.agent_id,
				sessionApi: "agents",
				localWorkspaceJson: start.local_workspace_json,
				status: "running",
				title: start.title ?? undefined,
			});
			await chargeTurn?.(charge);
		});
		return read(start, info.session_id);
	}

	async function recover(start: AgentsSessionStart) {
		if (start.session_id) return read(start, start.session_id);
		const found = await gateway.findAgentsStart?.(start.agent_id, start.start_id).catch(() => null);
		if (!found) throw pendingAgentsStart();
		return complete(start, found);
	}

	async function submit(start: AgentsSessionStart, text: string, localWorkspace?: LocalWorkspaceSelection) {
		let info: GatewaySessionInfo;
		try {
			info = await gateway.createSession({
				agentId: start.agent_id,
				sessionApi: "agents",
				agentsStart: {
					id: start.start_id,
					text,
					agentSlug: start.agent_slug,
					memberId: start.member_id,
					localWorkspace,
				},
			});
		} catch (error) {
			if (error instanceof GatewaySendRejectedError) {
				await starts.reject(start.start_id);
				throw error;
			}
			throw pendingAgentsStart();
		}
		return complete(start, info);
	}

	async function run(input: StartAgentsSessionInput) {
		const { memberId, slug, agentId, message, title = null } = input;
		const startId = digest(JSON.stringify([memberId, slug, message.client_message_id]));
		const hash = digest(message.text);
		async function replay(existing: AgentsSessionStart) {
			const stored = existing.local_workspace_json
				? (JSON.parse(existing.local_workspace_json) as LocalWorkspaceSelection)
				: null;
			if (
				existing.request_hash !== hash ||
				existing.title !== title ||
				stored?.path !== input.localWorkspace?.path ||
				stored?.kind !== input.localWorkspace?.kind
			) {
				throw new KitError("conflict", "请求标识已用于其他内容，请重新发送");
			}
			return recover(existing);
		}

		const existing = await starts.get(startId);
		if (existing) return replay(existing);
		const pending = await starts.pending(memberId);
		if (pending) {
			await recover(pending);
			throw new KitError("conflict", "已找回此前提交的会话，请从会话列表继续", { retryable: true });
		}
		if (!agentId) throw new KitError("conflict", "该入口当前未启用 Agents API 新会话");
		let localWorkspaceJson: string | undefined;
		if (input.localWorkspace) {
			if (!localWorkspaces) throw new KitError("forbidden", "当前会话无法使用本机工作区");
			localWorkspaceJson = await localWorkspaces.prepare(memberId, slug, "agents", input.localWorkspace);
		}
		const start = await admit(input, async (admission) => {
			const row: AgentsSessionStart = {
				...admission,
				start_id: startId,
				local_workspace_json: localWorkspaceJson,
				member_id: memberId,
				agent_slug: slug,
				agent_id: agentId,
				client_message_id: message.client_message_id,
				request_hash: hash,
				session_id: null,
				title,
			};
			return (await starts.reserve(row)) ? row : undefined;
		});
		if (start) return submit(start, message.text, input.localWorkspace);
		const winner = await starts.get(startId);
		if (winner) return replay(winner);
		throw pendingAgentsStart();
	}

	return (input: StartAgentsSessionInput) => locked(input.memberId, () => run(input));
}
