import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { localAgentTargets } from "@openagentkit/device-sdk";
import type { DeviceTurnRef, DirectDeviceAuthority } from "@openagentkit/device-sdk/channel";
import type {
	DeviceRoutingDecision,
	DeviceRoutingInput,
	DeviceRoutingPolicy,
	DeviceSubmission,
} from "@openagentkit/device-sdk/routing";
import { z } from "zod";
import type {
	DeviceAgent,
	DeviceAssignment,
	DeviceIntent,
	DeviceJob,
	DeviceRef,
	DeviceResult,
	DeviceScope,
	DeviceStore,
	DeviceTurn,
} from "./contract.js";
import { DirectJobs, directDigest, isDirectSession } from "./direct.js";
import { DeviceError } from "./errors.js";
import type { DeviceDispatchHost, SubmissionKey } from "./host.js";
import { DeviceLookups } from "./lookups.js";
import { DeviceAgentSchema } from "./schemas.js";

type Settings = { ttlMs?: number };
type ClaimOptions = { waitMs?: number; supportsResume?: boolean; supportsPlanning?: boolean; autoWrite?: true };
function failure(e: unknown): e is Error & { code: string; retryable: boolean } {
	return (
		e instanceof DeviceError ||
		(e instanceof Error &&
			"code" in e &&
			typeof e.code === "string" &&
			"retryable" in e &&
			typeof e.retryable === "boolean")
	);
}
const references = z
	.array(z.string().regex(/^[a-f0-9]{24}$/))
	.min(1)
	.max(60)
	.refine((v) => new Set(v).size === v.length);
const decision = z.union([
	z.strictObject({ reject: z.enum(["invalid_request", "conflict"]) }),
	z.strictObject({
		request: z.string().trim().min(1).max(12000),
		instructions: z.string().max(4096).optional(),
		targets: references,
		allowed: references.optional(),
		relayTarget: z.string().min(1).optional(),
		explicitAgent: DeviceAgentSchema.optional(),
	}),
]);
const invalid = () => new DeviceError("invalid_request", "请核实设备、项目和执行器授权");
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const terminal = new Set(["expired", "cancelled", "revoked", "delivered"]);
const conflict = () => new DeviceError("conflict", "设备作业或原会话待办已变化，请核对任务状态");
const pollRecheckMs = 5_000;
const promptDigest = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * 一次独立后台委派绑定一个已受理的 MA 用户事件。正文只从 Provider 历史重建，
 * 不从设备的长轮询凭据推导员工权限，也不接管普通聊天或页面本机工具的待办。
 */
export class DeviceDispatchService {
	private readonly direct = new DirectJobs();

	bindDirect(owner: string, workspace: string, authority: DirectDeviceAuthority) {
		this.direct.bind(owner, workspace, authority);
		return async (requestId: string, lookupOnly = false) => {
			await this.host.requireActive(owner);
			return this.direct.submit(this.queue, owner, requestId, this.options.ttlMs ?? 86400000, lookupOnly);
		};
	}

	directResult(job: DeviceJob, workspace: string) {
		const saved = this.queue.job(job.owner, job.jobId);
		if (saved.state !== "delivered" || !isDirectSession(saved.sessionId)) throw conflict();
		return this.direct.result(saved, workspace);
	}
	private readonly lookups = new DeviceLookups();
	private readonly work = new Map<string, Promise<void>>();
	private readonly recheckAt = new Map<string, number>();
	private readonly sending = new Map<string, string>();
	private readonly polling = new Map<string, AbortController>();
	private timer?: ReturnType<typeof setInterval>;
	private stopped = false;
	private cursor = 0;
	private routing?: DeviceRoutingPolicy;
	constructor(
		private readonly store: DeviceStore,
		private readonly host: DeviceDispatchHost,
		private readonly options: Settings = {},
	) {
		this.timer = setInterval(() => this.tick(), 1500);
		this.timer.unref();
	}
	async onModuleDestroy() {
		this.stopped = true;
		this.lookups.close();
		clearInterval(this.timer);
		for (const poll of this.polling.values()) poll.abort();
		await Promise.allSettled(this.work.values());
	}
	private get queue() {
		if (this.stopped) throw new DeviceError("not_found", "后台设备服务未启用");
		return this.store;
	}
	setDefault(owner: string, deviceId: string, agent: DeviceAgent) {
		this.queue.setDefault(owner, deviceId, agent);
	}
	/** 受信宿主从已认证的设备身份取 owner 和 deviceId。旧存储未实现改名时抛出 not_found。 */
	rename(owner: string, deviceId: string, expectedName: string, name: string) {
		const queue = this.queue;
		if (typeof queue.rename !== "function") throw new DeviceError("not_found", "当前设备存储不支持改名");
		return queue.rename(owner, deviceId, expectedName, name);
	}
	async locate(owner: string, path: string) {
		await this.host.requireActive(owner);
		const devices = this.queue.devices(owner).filter((d) => !d.revoked && d.ready.length > 0 && this.queue.online(d));
		const found = await this.lookups.find(
			devices.map((d) => d.deviceId),
			path,
		);
		await this.host.requireActive(owner);
		return this.queue
			.devices(owner)
			.filter((d) => !d.revoked && d.ready.length && this.queue.online(d) && found.includes(d.deviceId))
			.map((d) => d.deviceId);
	}
	invite(owner: string, scope: DeviceScope) {
		return this.queue.invite(owner, scope);
	}
	pair(input: { code: string }) {
		return this.queue.pair(input.code);
	}
	devices(owner: string) {
		return this.queue
			.devices(owner)
			.map(({ owner: _owner, ...info }) => ({ ...info, online: this.queue.online({ ...info, owner }) }));
	}
	revoke(owner: string, id: string) {
		this.queue.revoke(owner, id);
		this.lookups.cancel(id);
		return { ok: true as const };
	}
	async applicationDevice(token: string) {
		const { owner, deviceId } = this.queue.authenticate(token);
		await this.host.requireActive(owner);
		if (this.queue.authenticate(token).deviceId !== deviceId) throw conflict();
		return Object.freeze({ owner, deviceId });
	}
	async heartbeat(
		token: string,
		input: {
			ready: DeviceAgent[];
			readOnly?: boolean;
			ref?: DeviceRef;
			lookup?: boolean;
			match?: { id: string; found: boolean };
		},
	) {
		const d = this.queue.authenticate(token);
		await this.host.requireActive(d.owner);
		const state = this.queue.heartbeat(d.deviceId, input.ready, input.ref, input.readOnly);
		if (d.write && input.readOnly) {
			// 降权已经提交，不能让撤回的待办再等一轮普通作业的后台复查。
			for (const turn of this.queue.turns()) {
				if (turn.owner !== d.owner || !turn.targets.some((t) => t.deviceId === d.deviceId && t.writable)) continue;
				this.recheckAt.delete(turn.round);
				this.kick(turn);
			}
		}
		const lookup =
			input.ready.length && input.lookup && !input.ref ? this.lookups.poll(d.deviceId, input.match) : undefined;
		return { ...state, ...(!input.ref && { supportsPlanning: true }), ...(lookup && { lookup }) };
	}
	/** 可信宿主在启动时绑定一次。策略不能替换设备授权、写许可或用户审批。 */
	bindRoutingPolicy(policy: DeviceRoutingPolicy) {
		if (typeof policy !== "function" || this.routing || this.sending.size || this.stopped) throw conflict();
		this.routing = policy;
	}
	roundFor(owner: string, input: DeviceSubmission) {
		return digest([
			owner,
			input.sessionId,
			input.clientMessageId,
			input.previousJobId,
			input.text,
			input.agent,
			input.deviceId,
		]);
	}
	private route(input: DeviceRoutingInput): DeviceRoutingDecision {
		const policy = this.routing;
		if (!policy) {
			const selected = input.targets.filter((t) =>
				input.previousTarget
					? t.target === input.previousTarget
					: input.explicitAgent
						? t.agent === input.explicitAgent
						: t.isDefault,
			);
			if (selected.length !== 1) throw new DeviceError("invalid_request", "请指定一台已配对的设备");
			return { request: input.text, targets: [selected[0]!.target], explicitAgent: input.explicitAgent };
		}
		let result: z.infer<typeof decision>;
		try {
			result = decision.parse(policy(input));
		} catch {
			// 不转发外部策略异常或校验细节，其中可能含用户原文。
			throw invalid();
		}
		if ("reject" in result) throw result.reject === "conflict" ? conflict() : invalid();
		// 渠道恢复会按原任务正文核对已受理的轮次，不能再剥离前缀或补指定执行器。
		if (
			input.channel &&
			(result.request !== input.text || (result.explicitAgent && result.explicitAgent !== input.explicitAgent))
		)
			throw invalid();
		if (!input.text.endsWith(result.request)) throw invalid();
		return result;
	}
	private previousJob(owner: string, input: DeviceSubmission) {
		const { sessionId, previousJobId, deviceId, agent: explicitAgent } = input;
		const previous = previousJobId ? this.queue.job(owner, previousJobId) : undefined;
		if (
			previous &&
			(previous.sessionId !== sessionId ||
				previous.state !== "delivered" ||
				previous.resultStatus !== "done" ||
				!previous.outputEventId ||
				previous.startedAt === undefined ||
				(deviceId && previous.deviceId !== deviceId) ||
				(explicitAgent && previous.agent !== explicitAgent))
		)
			throw conflict();
		return previous;
	}
	private candidates(owner: string, round: string, deviceId?: string, previous?: DeviceJob) {
		const devices = this.queue
			.devices(owner)
			.filter(
				(d) =>
					!d.revoked &&
					(!this.routing || d.ready.length > 0) &&
					d.owner === owner &&
					(!deviceId || d.deviceId === deviceId),
			);
		if (!devices.length || devices.length > 60) throw invalid();
		if (!this.routing && !previous && devices.length !== 1)
			throw new DeviceError("invalid_request", "请指定一台已配对的设备");
		const busy = this.queue.busyDevices(owner);
		return devices.flatMap((d) =>
			d.agents.map((agent) => ({
				target: digest([round, d.deviceId, d.project, agent]).slice(0, 24),
				device: d.deviceId,
				deviceName: d.name,
				agent,
				project: d.project,
				isDefault: d.defaultAgent === agent,
				online: this.queue.online(d),
				ready: d.ready.includes(agent),
				busy: busy.has(d.deviceId),
				writable: d.write,
			})),
		);
	}
	private prepare(owner: string, input: DeviceSubmission, round: string) {
		const { deviceId, agent: explicitAgent } = input;
		const text = input.text.trim();
		if (!text || text.length > 12000) throw invalid();
		const previous = this.previousJob(owner, input);
		const choices = this.candidates(owner, round, deviceId, previous);
		const previousTarget =
			previous &&
			choices.find(
				(t) => t.device === previous.deviceId && t.agent === previous.agent && t.project === previous.project,
			)?.target;
		if (previous && !previousTarget) throw conflict();
		// 策略只接收本轮的展示字段和不透明引用。所有权限在返回后从原配对记录重新取。
		const plan = this.route(
			Object.freeze({
				text,
				previousTarget,
				explicitAgent,
				...(input.channel === true && { channel: true as const }),
				targets: Object.freeze(
					choices.map(({ target, deviceName, project, agent, isDefault, online, ready, busy }) =>
						Object.freeze({ target, device: deviceName, project, agent, isDefault, online, ready, busy }),
					),
				),
			}),
		);
		if (explicitAgent && plan.explicitAgent && plan.explicitAgent !== explicitAgent) throw conflict();
		const agent = explicitAgent ?? plan.explicitAgent;
		const byRef = new Map(choices.map((t) => [t.target, t]));
		const visible = new Set(plan.targets);
		const shown = plan.targets.map((ref) => {
			const match = byRef.get(ref);
			if (!match || (previousTarget && match.target !== previousTarget) || (agent && match.agent !== agent))
				throw invalid();
			return match;
		});
		const relay = shown.find((t) => t.target === plan.relayTarget);
		if (plan.relayTarget && !relay) throw invalid();
		const allowed = (plan.allowed ?? plan.targets).map((ref) => {
			const match = visible.has(ref) && byRef.get(ref);
			if (!match) throw invalid();
			return match;
		});
		const targets = localAgentTargets(shown, relay?.device);
		const payload = JSON.stringify({ round, request: plan.request, targets, ...(agent && { explicitAgent: agent }) });
		const prompt = plan.instructions ? [plan.instructions, payload].join("\n") : payload;
		if (prompt.length > 32000) throw new DeviceError("invalid_request", "本轮候选过多或请求过长");
		return {
			prompt,
			targets: allowed.map(({ target, device, project, agent, writable }) => ({
				target,
				deviceId: device,
				project,
				agent,
				writable,
				...(previous && { previousJobId: previous.jobId }),
			})),
		};
	}
	async submit(owner: string, input: DeviceSubmission, onRejectedBeforeSend?: () => void) {
		const { sessionId } = input;
		if (isDirectSession(sessionId)) throw invalid();
		let locked = false;
		// 只有当前阶段能证明未发送时，才可释放接力账本。进入 Provider 后不再根据异常推断。
		let rejection: (() => boolean) | undefined;
		try {
			const q = this.queue;
			const round = this.roundFor(owner, input);
			// 身份校验本身会挂起。先登记在途轮次，重复请求即使先结束也不能证明首份未发送。
			const noIntent = () => !q.accepted(owner, sessionId, round) && !q.pending(round).length;
			const busy = this.sending.get(sessionId);
			if (!busy) {
				this.sending.set(sessionId, round);
				locked = true;
			}
			rejection = busy === round ? undefined : noIntent;
			await this.host.authorize(owner, sessionId);
			if (!locked) throw conflict();
			const prior = q.accepted(owner, sessionId, round);
			if (prior) return { round, turnEventId: prior.turnEventId };
			const [pending] = q.pending(round);
			if (pending) {
				rejection = undefined;
				return await this.checkDuplicate(pending);
			}
			// 预检可能与撤权并发，stage 失败时仍要确认没有同轮占位。
			const p = this.prepare(owner, input, round);
			await this.host.readyToSend(sessionId);
			// 在发题前冻结允许集合。即使回执已入主库、设备侧库尚未登记时崩溃，也不重新路由或发送。
			const plan = {
				owner,
				sessionId,
				round,
				targets: p.targets,
				expiresAt: Date.now() + (this.options.ttlMs ?? 86400000),
			};
			const intent = { ...plan, clientMessageId: input.clientMessageId, promptHash: promptDigest(p.prompt) };
			q.stage(intent);
			rejection = () => q.releaseUnsent(intent);
			const turnEventId = await this.host.send(owner, sessionId, p.prompt, input.clientMessageId, () => {
				rejection = undefined;
			});
			rejection = undefined;
			if (!turnEventId) throw conflict();
			const turn = { ...plan, turnEventId };
			q.remember(turn);
			if (!this.isCancelled(owner, turn)) this.kick(turn);
			return { round: turn.round, turnEventId };
		} catch (error) {
			if (onRejectedBeforeSend && rejection?.()) onRejectedBeforeSend();
			throw error;
		} finally {
			if (locked) this.sending.delete(sessionId);
		}
	}
	/** 没有设备调用的追问也必须是本成员、同一用户事件和已登记轮次，取消后不能再作为预览。 */
	acceptedHash(owner: string, ref: DeviceTurnRef) {
		const accepted = this.queue.accepted(owner, ref.sessionId, ref.round);
		if (!accepted || accepted.cancelled || accepted.turnEventId !== ref.turnEventId) throw conflict();
		return accepted.promptHash;
	}
	cancelTurn(owner: string, ref: DeviceTurnRef, beforeStartOnly = false) {
		return this.queue.cancelTurn(owner, ref, beforeStartOnly);
	}
	/** 仅按原受理三元组查询。无作业时供宿主区分已关闭轮次和仍等待模型的轮次。 */
	isCancelled(owner: string, ref: DeviceTurnRef) {
		const saved = this.queue.accepted(owner, ref.sessionId, ref.round);
		return saved?.turnEventId === ref.turnEventId && saved.cancelled;
	}
	async recoverSubmission(owner: string, input: DeviceSubmission, includeClosed = false) {
		if (isDirectSession(input.sessionId)) throw invalid();
		const round = this.roundFor(owner, input);
		const accepted = this.queue.accepted(owner, input.sessionId, round);
		if (accepted?.cancelled) {
			if (!includeClosed) return;
			await this.host.authorize(owner, input.sessionId);
			return { round, turnEventId: accepted.turnEventId };
		}
		return this.restore(
			{ owner, round, sessionId: input.sessionId, clientMessageId: input.clientMessageId },
			input.text.trim(),
		);
	}
	private async checkDuplicate(plan: DeviceIntent) {
		const restored = await this.restore(plan);
		if (restored) return restored;
		throw new DeviceError("request_pending", "原始提交尚待核对，不能重复发题", { retryable: true });
	}
	// 只按原有用量账本的明确回执恢复，绝不根据候选、用户消息相似度或当前策略推测。
	private async restore(entry: SubmissionKey, request?: string) {
		const { owner, sessionId, round, clientMessageId } = entry;
		const q = this.queue;
		const [plan] = q.pending(round);
		const prior = q.accepted(owner, sessionId, round);
		if (!plan && !prior) return;
		if (plan && (plan.owner !== owner || plan.sessionId !== sessionId || plan.clientMessageId !== clientMessageId))
			return;
		const turnEventId = await this.host.recoverSubmission(entry, plan?.promptHash ?? prior?.promptHash, request);
		if (!turnEventId || (prior && (prior.cancelled || prior.turnEventId !== turnEventId))) return;
		if (plan) {
			const turn = { owner, sessionId, round, turnEventId, targets: plan.targets, expiresAt: plan.expiresAt };
			q.remember(turn);
			this.recheckAt.delete(round);
			if (!this.isCancelled(owner, turn)) this.kick(turn);
		}
		return { round, turnEventId };
	}
	private refreshJobs(owner: string, sessionId?: string) {
		this.queue.sweep();
		for (const turn of [...this.queue.turns(), ...this.queue.pending()]) {
			if (turn.owner === owner && (!sessionId || turn.sessionId === sessionId)) this.kick(turn);
		}
	}
	async jobForTurn(owner: string, turn: DeviceTurnRef) {
		this.refreshJobs(owner, turn.sessionId);
		return this.queue.jobForTurn(owner, turn);
	}
	async jobs(owner: string, sessionId?: string) {
		this.refreshJobs(owner, sessionId);
		return this.queue.jobs(owner, sessionId);
	}
	/** 签名验证已在 Controller 完成；通知只唤醒已有受理轮次，不能产生新的授权。 */
	acceptNotification(eventId: string, sessionId: string) {
		if (this.queue.acceptNotification(eventId, sessionId)) queueMicrotask(() => this.tick());
	}
	private consumeNotifications(turns: DeviceTurn[]) {
		const q = this.queue;
		for (const event of q.notifications(64)) {
			const matches = turns.filter((t) => t.sessionId === event.sessionId);
			if (!matches.length) {
				// 若通知先于发题回执，remember 后的补查会独立读取完整历史。
				q.completeNotification(event.eventId);
				continue;
			}
			if (this.work.size >= 8) break;
			for (const turn of matches) {
				this.recheckAt.delete(turn.round);
				this.kick(turn, event.eventId);
			}
		}
	}
	private tick() {
		if (this.stopped) return;
		let list: (DeviceTurn | DeviceIntent)[];
		try {
			// turns() 在同一事务内先清理到期项，空闲调度不重复执行 sweep。
			const turns = this.store.turns();
			this.consumeNotifications(turns);
			list = [...turns, ...this.store.pending()];
		} catch {
			// 侧库暂不可读时不签发许可，下一轮重新扫描，不能让轮询异常终止宿主。
			return;
		}
		const watching = new Set(list.map((t) => t.round));
		for (const round of this.recheckAt.keys()) if (!watching.has(round)) this.recheckAt.delete(round);
		for (let i = 0; i < list.length && this.work.size < 8; i++) {
			const turn = list[this.cursor % list.length];
			this.cursor = (this.cursor + 1) % list.length;
			if (turn) this.kick(turn);
		}
	}
	private kick(turn: DeviceTurn | DeviceIntent, eventId?: string) {
		if (this.stopped || this.work.has(turn.round) || (this.recheckAt.get(turn.round) ?? 0) > Date.now()) return;
		if ("clientMessageId" in turn) {
			if (this.sending.has(turn.sessionId)) return;
			this.recheckAt.set(turn.round, Date.now() + 15000);
			const run = this.restore(turn)
				.then(() => undefined)
				.catch(() => {
					/* 主账本或历史暂时不可用，保留原意图，等待下次核对。 */
				})
				.finally(() => this.work.delete(turn.round));
			this.work.set(turn.round, run);
			return;
		}
		const run = this.reconcile(turn)
			.then(() => {
				if (eventId && !this.stopped) this.queue.completeNotification(eventId);
			})
			.catch((e: unknown) => {
				// 读取失败重查；不能因网络错误重派，亦不能重发已进入 posting 的提交。
				if (failure(e) && e.retryable) this.recheckAt.set(turn.round, Date.now() + 5000);
				if (failure(e) && ["not_found", "forbidden"].includes(e.code) && !this.stopped) {
					try {
						this.retire(turn);
					} catch {
						this.recheckAt.delete(turn.round);
					}
				}
			})
			.finally(() => this.work.delete(turn.round));
		this.work.set(turn.round, run);
	}
	private retire(turn: DeviceTurn) {
		const q = this.queue;
		const job = q.jobForTurn(turn.owner, turn);
		if (job && !terminal.has(job.state)) q.expire(job.jobId);
		q.forget(turn.round);
	}
	private async reconcile(turn: DeviceTurn) {
		const q = this.queue;
		const { owner, round } = turn;
		const job = q.jobForTurn(owner, turn);
		if (job && terminal.has(job.state)) return this.finishTurn(turn, job);
		if (job?.state === "posting") {
			if (isDirectSession(turn.sessionId)) {
				await this.host.requireActive(owner);
				this.direct.deliver(this.queue, job);
				return;
			}
			await this.recover(job);
			return;
		}
		if (turn.expiresAt <= Date.now()) {
			if (!job) return void q.cancelTurn(owner, turn);
			this.retire(turn);
			return;
		}
		if (job?.state === "result" && job.startedAt === undefined) {
			await this.postResult(job, this.refusal(job));
			return;
		}
		if (job) {
			// 无人值守也需复查撤权和原轮中断。开工前和回填前另有同步复核，不能用缓存代替。
			this.recheckAt.set(round, Date.now() + (["running", "unknown"].includes(job.state) ? 10000 : 30000));
			await this.current(job);
			return;
		}
		if (isDirectSession(turn.sessionId)) {
			await this.host.requireActive(owner);
			this.direct.enqueue(this.queue, turn);
		} else await this.discover(turn);
	}
	private async finishTurn(turn: DeviceTurn, job: DeviceJob) {
		if (job.state === "revoked" && job.write && job.startedAt === undefined && !isDirectSession(job.sessionId)) {
			const device = this.queue.devices(turn.owner).find((d) => d.deviceId === job.deviceId);
			if (device && !device.write) return this.stopReadOnlyWrite(turn, job.requestDigest, job);
		}
		this.queue.forget(turn.round);
	}
	/** 只结束原轮尚在等待的写调用。证据不全时保留监视，换轮或换调用时只结束本地核对。 */
	private async stopReadOnlyWrite(turn: DeviceTurn, expected: string, job?: DeviceJob) {
		const { owner, sessionId, round } = turn;
		const beforeInterrupt = async () => {
			await this.host.authorize(owner, sessionId);
			const req = job ? await this.host.verify(job) : await this.host.discover(turn);
			if (!req) throw conflict();
			await this.host.authorize(owner, sessionId);
			// 同一轮只由一个调度器串行核对。远端中断响应可能丢失，发送前持久化停查，重启不重发。
			if (job) this.queue.forget(round);
			else if (this.queue.cancelTurn(owner, turn) !== true) throw conflict();
			if (req === "ended" || digest(req) !== expected || turn.expiresAt <= Date.now()) throw conflict();
		};
		if (this.host.interruptPending) return this.host.interruptPending(turn, beforeInterrupt, job);
		// 旧宿主仅接受有原始作业的中断，与成员取消使用同一身份核验。
		await beforeInterrupt();
		if (job) await this.host.interrupt(owner, sessionId, job);
	}
	private async discover(turn: DeviceTurn) {
		const q = this.queue;
		const { owner, sessionId, round } = turn;
		await this.host.authorize(owner, sessionId);
		const req = await this.host.discover(turn);
		if (req === "ended") return this.retire(turn);
		if (!req || req.task.round !== round) return;
		const choice = turn.targets.find((c) => c.target === req.task.target);
		if (!choice || (req.task.write && !choice.writable)) {
			q.cancelTurn(owner, turn);
			return;
		}
		const device = q.devices(owner).find((d) => d.deviceId === choice.deviceId && !d.revoked);
		if (!device) {
			q.cancelTurn(owner, turn);
			return;
		}
		const write = !!req.task.write;
		if (write && !device.write) return this.stopReadOnlyWrite(turn, digest(req));
		q.enqueue({
			owner,
			sessionId,
			round,
			turnEventId: turn.turnEventId,
			deviceId: choice.deviceId,
			project: choice.project,
			agent: choice.agent,
			write,
			target: choice.target,
			...(choice.previousJobId && { previousJobId: choice.previousJobId }),
			requestDigest: digest(req),
			requestEventId: req.requestEventId,
			callId: req.callId,
			threadId: req.threadId,
			expiresAt: turn.expiresAt,
			approvalRequired: write,
		});
	}
	private async verifyOriginal(job: DeviceJob, cancellationHash?: string) {
		if (isDirectSession(job.sessionId)) {
			await this.host.requireActive(job.owner);
			return { task: this.direct.read(job) };
		}
		await this.host.authorize(job.owner, job.sessionId);
		const req = await this.host.verify(job, cancellationHash);
		if (!req) throw conflict();
		if (req === "ended" || digest(req) !== job.requestDigest) {
			this.queue.expire(job.jobId);
			throw conflict();
		}
		await this.host.authorize(job.owner, job.sessionId);
		return req;
	}
	private async current(job: DeviceJob) {
		const req = await this.verifyOriginal(job);
		const latest = this.queue.job(job.owner, job.jobId);
		if (terminal.has(latest.state) || latest.expiresAt <= Date.now()) throw conflict();
		return req;
	}
	private async describe(job: DeviceJob) {
		const { task } = await this.current(job);
		return {
			agent: job.agent,
			project: job.project,
			objective: task.objective,
			path: task.path,
			write: job.write,
			...("plan" in task && task.plan && { plan: true as const }),
		};
	}
	async preview(owner: string, id: string) {
		return this.describe(this.queue.job(owner, id));
	}
	/** 受托审批在异步原文核验后、写入前再次同步检查调用设备身份。 */
	async approve(owner: string, id: string, verifyCaller?: () => void) {
		await this.current(this.queue.job(owner, id));
		verifyCaller?.();
		return this.queue.approve(owner, id);
	}
	async cancel(owner: string, id: string) {
		const previous = this.queue.job(owner, id);
		const hash = this.queue.accepted(owner, previous.sessionId, previous.round)?.promptHash;
		const cancelled = this.queue.cancel(owner, id);
		if (previous.state === "cancelled" || isDirectSession(previous.sessionId)) return cancelled;
		// 先撤销设备许可，再核对并停止原 MA 轮；若已换轮或回执不明，不能误中断后续会话。
		try {
			await this.verifyOriginal(cancelled, hash);
			await this.host.interrupt(owner, cancelled.sessionId, cancelled);
		} catch (e) {
			if (!(failure(e) && e.code === "conflict"))
				throw new DeviceError("conflict", "设备已取消，MA 原轮停止状态待核对");
		}
		return cancelled;
	}
	private async assignment(
		owner: string,
		token: string,
		ref: DeviceRef,
		signal: AbortSignal,
	): Promise<DeviceAssignment | null> {
		const q = this.queue;
		const job = q.job(owner, ref.jobId);
		const preview = await this.describe(job);
		if (signal.aborted) return null;
		if (q.authenticate(token).deviceId !== job.deviceId || q.job(owner, job.jobId).state !== "claimed")
			throw conflict();
		return {
			...ref,
			...preview,
			deviceId: job.deviceId,
			expiresAt: job.expiresAt,
			...(job.previousJobId && { previousJobId: job.previousJobId }),
		};
	}
	private async pollClaim(token: string, owner: string, input: ClaimOptions, signal: AbortSignal) {
		const q = this.queue;
		const until = Date.now() + Math.min(15000, input.waitMs ?? 0);
		await this.host.requireActive(owner);
		let recheck: (() => string | undefined) | undefined;
		while (!signal.aborted) {
			const device = q.authenticate(token);
			const auto = input.autoWrite === true && device.write && device.autoWrite === true;
			// 有效预览可复用，空队列或候选已失效时重新选择。同步复核到领取之间不能有 await。
			let autoJobId = auto ? recheck?.() : undefined;
			if (auto && !autoJobId && this.host.approveNextWrite) {
				recheck = await this.host.approveNextWrite(device.owner, device.deviceId, signal);
				if (signal.aborted) return null;
				autoJobId = recheck?.();
			}
			const ref = q.claim(device.deviceId, input.supportsResume, autoJobId);
			const remaining = until - Date.now();
			if (ref || !(remaining > 0)) return ref;
			// 空领与监听注册之间不能有 await。跨连接更新由低频补查及截止前最后一次领取覆盖。
			await q.waitForWork(device.deviceId, Math.min(pollRecheckMs, remaining), signal);
		}
		return null;
	}
	async claim(token: string, input: ClaimOptions, disconnect?: AbortSignal): Promise<DeviceAssignment | null> {
		const device = this.queue.authenticate(token);
		if (this.polling.has(device.deviceId)) throw conflict();
		const poll = new AbortController();
		const signal = disconnect ? AbortSignal.any([disconnect, poll.signal]) : poll.signal;
		if (signal.aborted) return null;
		// 宿主核对可能仍在等待远端历史。断线或关停即释放轮询，迟到的结果不能再进入领取事务。
		const disconnected = new Promise<null>((resolve) => {
			signal.addEventListener("abort", () => resolve(null), { once: true });
		});
		this.polling.set(device.deviceId, poll);
		try {
			const ref = await Promise.race([this.pollClaim(token, device.owner, input, signal), disconnected]);
			if (!ref || signal.aborted) return null;
			const job = await Promise.race([this.assignment(device.owner, token, ref, signal), disconnected]);
			if (job?.plan && !input.supportsPlanning) {
				this.reject(token, { ...ref, reason: "invalid_target" });
				return null;
			}
			return job;
		} finally {
			this.polling.delete(device.deviceId);
			poll.abort();
		}
	}
	async ack(token: string, ref: DeviceRef) {
		this.queue.acknowledge(this.queue.authenticate(token).deviceId, ref);
		return { ok: true as const };
	}
	private refusal(job: DeviceJob): DeviceResult {
		return { status: "failed", text: job.write ? "设备只读或不支持此目标，未开工。" : "设备无法核实目标，未开工。" };
	}
	reject(token: string, input: DeviceRef & { reason: "read_only" | "invalid_target" }) {
		const d = this.queue.authenticate(token);
		const job = this.queue.job(d.owner, input.jobId);
		if (job.deviceId !== d.deviceId) throw conflict();
		this.queue.reject(d.deviceId, input, this.resultDigest(job, this.refusal(job)));
		this.recheckAt.delete(job.round);
		return { ok: true as const };
	}
	async start(token: string, ref: DeviceRef) {
		const d = this.queue.authenticate(token);
		const job = this.queue.job(d.owner, ref.jobId);
		if (job.deviceId !== d.deviceId || job.state !== "acked") throw conflict();
		await this.current(job);
		if (isDirectSession(job.sessionId)) this.direct.read(job);
		this.queue.start(d.deviceId, ref);
		return { ok: true as const };
	}
	private async recover(job: DeviceJob) {
		const eventId = await this.host.receipt(job);
		if (eventId) this.queue.delivered(job.jobId, eventId);
	}
	private async postResult(job: DeviceJob, result: DeviceResult) {
		if (isDirectSession(job.sessionId)) {
			await this.current(job);
			this.direct.deliver(this.queue, this.queue.job(job.owner, job.jobId), result);
			return;
		}
		const { output, is_error } = this.host.encode(job, result);
		const hash = digest(output);
		if (job.resultDigest !== hash) throw conflict();
		await this.current(job);
		await this.host.submitResult(
			job,
			{ output, is_error },
			async () => {
				await this.current(job);
			},
			() => this.queue.posting(job.jobId, hash),
		);
	}
	private async tryPost(job: DeviceJob, input: DeviceResult) {
		try {
			await this.postResult(job, input);
		} catch (error) {
			if (!(failure(error) && error.code === "conflict")) throw error;
			const current = this.queue.job(job.owner, job.jobId);
			// 异步核验期间，同一回填可能已被另一请求确认。只复用同一结果的原回执。
			if (!job.receipt || current.receipt !== job.receipt || current.resultDigest !== job.resultDigest) throw error;
			if (terminal.has(current.state)) return { receipt: job.receipt, state: current.state, settled: true };
			if (!["result", "posting"].includes(current.state)) throw error;
			return { receipt: job.receipt, state: current.state, settled: false };
		}
	}
	private resultDigest(job: DeviceJob, result: DeviceResult) {
		return isDirectSession(job.sessionId) ? directDigest(result) : digest(this.host.encode(job, result).output);
	}
	async result(token: string, input: DeviceRef & DeviceResult) {
		const q = this.queue,
			d = q.authenticate(token, true);
		const { jobId, lease } = input;
		const row = q.job(d.owner, jobId);
		if (row.deviceId !== d.deviceId) throw conflict();
		const job = q.result(d.deviceId, { jobId, lease }, this.resultDigest(row, input), input.status);
		if (job.state === "result") {
			const deferred = await this.tryPost(job, input);
			if (deferred) return deferred;
		}
		const saved = q.job(d.owner, jobId);
		// 受理通常先于历史可见。仅短暂补读，避免设备为等待历史反复上传正文。
		if (saved.state === "posting" && !isDirectSession(saved.sessionId)) {
			await this.recover(saved);
			if (q.job(d.owner, jobId).state === "posting") {
				await wait(500);
				await this.recover(saved);
			}
		}
		const latest = q.job(d.owner, jobId);
		if (!latest.receipt) throw conflict();
		return { receipt: latest.receipt, state: latest.state, settled: terminal.has(latest.state) };
	}
}
