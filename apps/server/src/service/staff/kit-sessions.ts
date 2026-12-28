import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
	type ApplyRequest,
	type AttachmentRef,
	type ClarificationResponse,
	type CreateSessionRequest,
	type InboxAction,
	KitError,
	type LocalToolOutput,
	type SendMessageRequest,
	type SkydiveInput,
	type SkydiveResult,
	type ToolApprovalDecision,
} from "@openagentkit/sdk/protocol";
import type { GatewaySkydiveInput, ProviderGateway } from "../../gateway/types.ts";
import { KIT_PROVIDER_GATEWAY } from "../../utils/injection-tokens.ts";
import { AgentAccessService } from "../shared/agent-access.ts";
import { AuditService } from "../shared/audit.ts";
import { CatalogResourceService } from "../shared/catalog-resources.ts";
import { ConfirmGate } from "../shared/confirm-gate.ts";
import { MemberDirectoryService } from "../shared/member-directory.ts";
import { FileService } from "../shared/session/files.ts";
import type { SessionDirectoryQuery } from "../shared/session/session-index.ts";
import { SessionIndexService } from "../shared/session/session-index.ts";
import { SessionService } from "../shared/session/sessions.ts";
import { QuotaService } from "../shared/usage/quota.ts";
import { UsageLimitService } from "../shared/usage/usage-limits.ts";
import { StaffCatalogService } from "./catalog.ts";
import { SkydiveShares } from "./skydive-shares.ts";

type SessionAction = "archive" | "delete";

function sessionPlanPrefix(sessionId: string, action: SessionAction) {
	return `sessplan_${sessionId}_${action}_`;
}

/** 员工端会话用例，复用共享运行时并约束体验会话归属。 */
@Injectable()
export class KitSessionService {
	private readonly shares = new SkydiveShares();

	constructor(
		@Inject(AuditService) private readonly audit: AuditService,
		@Inject(AgentAccessService) private readonly access: AgentAccessService,
		@Inject(StaffCatalogService) private readonly catalog: StaffCatalogService,
		@Inject(FileService) private readonly files: FileService,
		@Inject(ConfirmGate) private readonly gate: ConfirmGate,
		@Inject(KIT_PROVIDER_GATEWAY) private readonly gateway: ProviderGateway,
		@Inject(QuotaService) private readonly quota: QuotaService,
		@Inject(SessionIndexService) private readonly sessionIndex: SessionIndexService,
		@Inject(SessionService) private readonly sessions: SessionService,
		@Inject(UsageLimitService) private readonly usageLimits: UsageLimitService,
		@Inject(CatalogResourceService) private readonly catalogResources: CatalogResourceService,
		@Inject(MemberDirectoryService) private readonly memberDirectory: MemberDirectoryService,
	) {}

	listAgents(subject: string) {
		return this.sessions.listAgents(subject);
	}

	async events(subject: string, sessionId: string, options: Parameters<SessionService["events"]>[1]) {
		const row = await this.requireSession(subject, sessionId);
		return this.sessions.events(row.session_id, options, row.status === "running" && row.access.permission === "use");
	}

	async threads(subject: string, sessionId: string, options: Parameters<SessionService["threads"]>[1]) {
		const row = await this.requireSession(subject, sessionId);
		return this.sessions.threads(row.session_id, options);
	}

	async threadEvents(
		subject: string,
		sessionId: string,
		threadId: string,
		options: Parameters<SessionService["threadEvents"]>[2],
	) {
		const row = await this.requireSession(subject, sessionId);
		return this.sessions.threadEvents(row.session_id, threadId, options);
	}

	openStream(sessionId: string, options: Parameters<SessionService["openStream"]>[1]) {
		return this.sessions.openStream(sessionId, options);
	}

	async requireSession(subject: string, sessionId: string) {
		const row = await this.sessionIndex.getForSubject(sessionId, subject);
		const access = row ? await this.access.sessionAccess(subject, row.catalog_entry_id) : null;
		if (!row || !access) throw new KitError("not_found", "会话不存在");
		return { ...row, access };
	}

	/** Worker 不经过员工 Cookie 登录，后台处理前须重新核对配对成员当前是否有效。 */
	async requireActiveDeviceMember(subject: string): Promise<void> {
		const member = await this.memberDirectory.findById(subject);
		if (member?.status !== "active") throw new KitError("forbidden", "设备任务未获授权");
	}

	async watchSession(subject: string, sessionId: string) {
		const row = await this.requireSession(subject, sessionId);
		if (this.access.mode === "prepare") return undefined;
		if (row.access.history_only || row.catalog_entry_id === null) throw new KitError("forbidden", "该会话仅可查看历史");
		return this.access.watch(subject, row.catalog_entry_id);
	}

	private async requireUse(subject: string, entryId: string | null) {
		const access = await this.access.sessionAccess(subject, entryId);
		if (!access) throw new KitError("not_found", "会话不存在");
		if (access.permission !== "use") throw new KitError("forbidden", "该会话仅可查看历史");
	}

	async create(subject: string, input: CreateSessionRequest) {
		const { catalog, files, sessions } = this;
		const entry = await catalog.requirePublished(subject, input.agent_slug, "use");
		await files.requireUploads(subject, input.files ?? []);
		const sessionFiles = this.mergeSessionFiles(entry.files ?? [], input.files ?? []);
		const info = await sessions.create(
			{
				subjectId: subject,
				agentSlug: entry.slug,
				catalogEntryId: entry.id,
				remoteAgentId: entry.remote_agent_id,
				...(entry.agent_version != null ? { remoteAgentVersion: entry.agent_version } : {}),
				memoryStores: entry.memory_stores,
				vaultIds: entry.vault_ids,
				...(entry.remote_environment_id ? { remoteEnvironmentId: entry.remote_environment_id } : {}),
				...(input.title ? { title: input.title } : {}),
				...(sessionFiles.length ? { files: sessionFiles } : {}),
			},
			async () => {
				const current = await catalog.requirePublished(subject, input.agent_slug, "use");
				if (current.id !== entry.id) throw new KitError("not_found", "智能体不存在或不可访问");
			},
		);
		return {
			session_id: info.session_id,
			agent_slug: entry.slug,
			status: info.status,
			created_at: new Date().toISOString(),
			...(info.files?.length ? { files: info.files } : {}),
		};
	}

	/** 只接受服务端读取的目录文件；调用前必须独立校验所有成员附件的本人归属。 */
	private mergeSessionFiles(catalogFiles: AttachmentRef[], memberFiles: AttachmentRef[]): AttachmentRef[] {
		const merged = new Map(catalogFiles.map((file) => [file.file_id, file]));
		for (const file of memberFiles) {
			if (merged.has(file.file_id)) continue;
			const path = file.mount_path?.trim();
			merged.set(
				file.file_id,
				path?.startsWith("/") ? { ...file, mount_path: this.catalogResources.explicitMountPath(path) } : file,
			);
		}
		if (merged.size > 10) throw new KitError("invalid_request", "目录文件与本次附件合计不能超过 10 个");
		// 目录挂载在前保留配置路径；成员同名文件由既有路径解析加后缀，不覆盖目录文件。
		return [...merged.values()];
	}

	async detail(subject: string, sessionId: string) {
		const row = await this.requireSession(subject, sessionId);
		const remote = await this.gateway.getSession(row.session_id);
		return {
			...row.summary,
			text_steer_enabled: row.textSteerEnabled,
			...(this.access.mode === "enforced" ? row.access : {}),
			...(remote?.status ? { remote_status: remote.status } : {}),
			...(remote?.usage ? { usage: remote.usage } : {}),
			...(remote?.stats ? { stats: remote.stats } : {}),
			...(row.files.length ? { files: row.files } : {}),
			...(row.messageFiles.length ? { message_files: row.messageFiles } : {}),
		};
	}

	async artifacts(subject: string, sessionId: string) {
		const row = await this.requireSession(subject, sessionId);
		return this.gateway.listSessionFiles(row.session_id);
	}

	async rename(subject: string, sessionId: string, title: string) {
		const { sessionIndex } = this;
		const row = await this.requireSession(subject, sessionId);
		await sessionIndex.setTitle(row.session_id, title);
		const updated = await sessionIndex.get(row.session_id);
		if (!updated) throw new KitError("not_found", "会话不存在");
		return {
			...updated.summary,
			text_steer_enabled: updated.textSteerEnabled,
			...(this.access.mode === "enforced" ? row.access : {}),
		};
	}

	async setTextSteer(subject: string, sessionId: string, enabled: boolean) {
		await this.requireWritableSession(subject, sessionId);
		return this.sessions.writeInbox(sessionId, async () => {
			const row = await this.requireWritableSession(subject, sessionId);
			await this.sessionIndex.setTextSteer(row, enabled);
			return { ...row.summary, text_steer_enabled: enabled, ...(this.access.mode === "enforced" ? row.access : {}) };
		});
	}

	async listPage(subject: string, query: Omit<SessionDirectoryQuery, "catalogEntryIds">) {
		if (query.activeEntryOnly && !query.agentSlug)
			throw new KitError("invalid_request", "查询当前条目会话时需要提供 agent_slug");
		const catalogEntryIds = query.q ? await this.catalog.matchingEntryIds(query.q) : undefined;
		return this.sessions.listPage(subject, { ...query, catalogEntryIds });
	}

	onModuleDestroy() {
		this.shares.clear();
		this.gateway.closeSkydive?.();
	}

	async skydive(subject: string, id: string, input: SkydiveInput, signal?: AbortSignal): Promise<SkydiveResult> {
		const authorize = () => this.requireWritableSession(subject, id);
		const forward = (command: GatewaySkydiveInput) => {
			if (!this.gateway.skydive) throw new KitError("provider_error", "尚未配置实时协作");
			return this.gateway.skydive(subject, id, command, signal);
		};
		if (input.op === "share_open" || input.op === "open")
			return this.shares.openLatest(
				subject,
				input.op,
				authorize,
				() => (input.op === "share_open" ? this.shares.open(subject, id, input.defer_activation) : forward(input)),
				signal,
			);
		await authorize();
		switch (input.op) {
			case "share_renew":
				this.shares.renew(subject, id, input.channel);
				return {};
			case "share_close":
				this.shares.close(subject, id, input.channel);
				return {};
		}
		return forward(input);
	}

	private async authorizeInbox(subject: string, id: string, steer: boolean) {
		const row = await this.requireWritableSession(subject, id);
		if (!steer) return;
		const latest = await this.sessionIndex.steerAccess(id, subject);
		if (latest.status === "archived" || latest.catalog_entry_id !== row.catalog_entry_id)
			throw new KitError("conflict", "会话状态已变化，请刷新后重试");
		if (!latest.textSteerEnabled && !this.shares.active(subject, id) && !this.gateway.hasActiveVoice?.(subject, id))
			throw new KitError("forbidden", "当前会话未开启引导");
	}

	async inbox(subject: string, id: string, action?: InboxAction) {
		const origin =
			action?.action === "steer"
				? this.sessions.watchTurn(
						id,
						action.expected_turn_id,
						action.expected_turn_boundary,
						action.expected_turn_input_id,
					)
				: undefined;
		const authorize = () => this.authorizeInbox(subject, id, action?.action === "steer");
		await authorize();
		const update = this.gateway.updateInbox?.bind(this.gateway);
		if (!this.gateway.inbox || !update) throw new KitError("provider_error", "当前服务暂不支持等待队列");
		if (!action) return this.sessions.readInbox(id);
		const unconfirmed = await this.sessions.writeInbox(
			id,
			async () => {
				const guard =
					action.action === "steer" ? await this.usageLimits.verifyQueuedSteer(id, authorize, origin) : undefined;
				if (!guard) await authorize();
				const change = action.action === "steer" ? { action: action.action, event_id: action.event_id } : action;
				guard?.assertCurrent();
				await update(id, change, authorize);
				if (guard && !(await guard.confirmed([action.event_id]))) return true;
				if (action.action === "withdraw") this.sessions.removeQueued(id, action.event_id);
				if (action.action !== "edit")
					await this.usageLimits.confirmInboxAction(subject, id, action.event_id, action.action);
				return false;
			},
			origin,
		);
		return { items: [], ...(unconfirmed && { turn_unconfirmed: true }) };
	}

	async send(subject: string, sessionId: string, input: SendMessageRequest, onProviderSend?: () => void) {
		const { files, quota, sessions, usageLimits } = this;
		const origin =
			input.delivery === "steer"
				? sessions.watchTurn(
						sessionId,
						input.expected_turn_id,
						input.expected_turn_boundary,
						input.expected_turn_input_id,
					)
				: undefined;
		if (
			!origin &&
			(input.expected_turn_id ||
				input.expected_turn_boundary !== undefined ||
				input.expected_turn_input_id !== undefined)
		)
			throw new KitError("invalid_request", "仅引导消息可以指定原轮次");
		const row = await this.requireSession(subject, sessionId);
		// 排队等候或加载附件期间，用户可能已结束协作或撤回文本偏好。
		const authorize = () =>
			input.delivery
				? this.authorizeInbox(subject, sessionId, input.delivery === "steer")
				: this.requireUse(subject, row.catalog_entry_id);
		await authorize();
		if (input.delivery && input.write_target) throw new KitError("conflict", "写入范围只在普通新轮次设置");
		// 附件归属在挂载前校验，挂载、发送与失败回滚由共享会话服务完成。
		if (input.attachments?.length) await files.requireUploads(subject, input.attachments);
		const result = await sessions.send(
			row.session_id,
			{
				text: input.text,
				...(input.delivery ? { delivery: input.delivery } : {}),
				...(input.write_target ? { writeTarget: input.write_target } : {}),
				...(input.client_message_id ? { clientMessageId: input.client_message_id } : {}),
				...(input.skills?.length ? { skills: input.skills } : {}),
				...(input.attachments?.length ? { attachments: input.attachments } : {}),
			},
			async () => {
				// 本地成员使用月度限额，匿名和外部身份继续使用 Credits 政策。
				return quota.reserveTurn({
					enforceLimit: !(await usageLimits.isMember(subject)),
					subjectId: subject,
					agentSlug: row.agent_slug,
					sessionId: row.session_id,
					...(input.client_message_id ? { clientMessageId: input.client_message_id } : {}),
				});
			},
			authorize,
			onProviderSend,
			origin,
		);
		return {
			session_id: row.session_id,
			accepted: true,
			event_ids: result.event_ids,
			...(result.turn_unconfirmed && { turn_unconfirmed: true }),
		};
	}

	async interrupt(subject: string, sessionId: string) {
		const row = await this.requireSession(subject, sessionId);
		const authorize = () => this.requireUse(subject, row.catalog_entry_id);
		await authorize();
		await this.sessions.interrupt(row.session_id, authorize);
		return { interrupted: true };
	}

	async plan(subject: string, sessionId: string, action: SessionAction) {
		await this.requireSession(subject, sessionId);
		const planId = sessionPlanPrefix(sessionId, action) + randomUUID().slice(0, 8);
		const issued = await this.gate.issue({ planId, action: `session.${action}`, subject });
		return {
			plan_id: planId,
			confirm_token: issued.confirmToken,
			destructive: true,
			expires_at: issued.expiresAt,
			diff: [{ resource: `session:${sessionId}`, action, destructive: true }],
		};
	}

	async apply(subject: string, sessionId: string, action: SessionAction, input: ApplyRequest) {
		const { audit, gate, sessions } = this;
		await this.requireSession(subject, sessionId);
		if (
			input.plan_id.slice(0, -8) !== sessionPlanPrefix(sessionId, action) ||
			!/^[0-9a-f]{8}$/.test(input.plan_id.slice(-8))
		) {
			throw new KitError("confirmation_required", "确认计划不适用于当前会话操作");
		}
		const name = `session.${action}`;
		await gate.consume({ planId: input.plan_id, action: name, subject, token: input.confirm_token });
		await sessions[action](sessionId, async () => {
			await this.requireSession(subject, sessionId);
		});
		await audit.append({ subject, action: name, target: sessionId });
		return action === "archive" ? { archived: true } : { deleted: true };
	}

	private async requireWritableSession(subject: string, sessionId: string) {
		const row = await this.requireSession(subject, sessionId);
		if (row.status === "archived") throw new KitError("conflict", "已归档的会话不可写入");
		if (row.access.permission !== "use") throw new KitError("forbidden", "该会话仅可查看历史");
		return row;
	}

	private async functionAccess(subject: string, sessionId: string) {
		await this.requireWritableSession(subject, sessionId);
	}

	async localTools(subject: string, sessionId: string) {
		await this.functionAccess(subject, sessionId);
		const state = await this.sessions.localTools(sessionId);
		await this.functionAccess(subject, sessionId);
		return state;
	}

	async submitLocalToolOutput(subject: string, sessionId: string, output: LocalToolOutput) {
		const authorize = () => this.functionAccess(subject, sessionId);
		await authorize();
		return this.sessions.submitLocalToolOutput(sessionId, output, authorize);
	}

	async submitDeviceResult(
		subject: string,
		sessionId: string,
		output: LocalToolOutput,
		check: () => Promise<void>,
		reserve: () => boolean,
	) {
		const authorize = async () => {
			await check();
			await this.functionAccess(subject, sessionId);
		};
		await this.functionAccess(subject, sessionId);
		return this.sessions.submitDeviceResult(sessionId, output, authorize, reserve);
	}

	async clarifications(subject: string, sessionId: string) {
		await this.functionAccess(subject, sessionId);
		const state = await this.sessions.clarifications(sessionId);
		await this.functionAccess(subject, sessionId);
		return state;
	}

	async submitClarification(subject: string, sessionId: string, response: ClarificationResponse) {
		const authorize = () => this.functionAccess(subject, sessionId);
		await authorize();
		return this.sessions.submitClarification(sessionId, response, authorize);
	}

	async approvals(subject: string, sessionId: string) {
		const row = await this.requireSession(subject, sessionId);
		if (this.access.mode === "enforced" && row.access.history_only)
			throw new KitError("forbidden", "该会话仅可查看历史");
		return this.sessions.toolApprovals(row.session_id);
	}

	async approve(subject: string, sessionId: string, decision: ToolApprovalDecision) {
		const { audit, sessions } = this;
		const row = await this.requireSession(subject, sessionId);
		const authorize = () => this.requireUse(subject, row.catalog_entry_id);
		await authorize();
		const result = await sessions.respondToolApproval(row.session_id, decision, authorize);
		await audit.append({
			subject,
			action: "session.tool_approval",
			target: row.session_id,
			detail: { batch_id: decision.batch_id, call_id: decision.call_id, result: decision.result },
		});
		return { session_id: row.session_id, accepted: true, event_ids: result.event_ids };
	}
}
