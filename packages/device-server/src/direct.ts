import { createHash } from "node:crypto";
import type { DeviceTurnRef, DirectDeviceAuthority, DirectDeviceTask } from "@openagentkit/device-sdk/channel";
import { z } from "zod";
import type { DeviceJob, DeviceResult, DeviceStore, DeviceTurn } from "./contract.js";
import { DeviceError } from "./errors.js";
import { DeviceAgentSchema, DeviceNameSchema } from "./schemas.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const taskSchema = z.strictObject({
	chain: id,
	deviceId: z.uuid(),
	agent: DeviceAgentSchema,
	project: DeviceNameSchema,
	objective: z.string().min(1).max(24000),
	write: z.boolean(),
	path: z.string().min(1).max(2048).optional(),
	previousJobId: z.uuid().optional(),
	plan: z.literal(true).optional(),
});
function conflict(): never {
	throw new DeviceError("conflict", "直派任务或设备范围已变化，请核对当前任务");
}

export const isDirectSession = (sessionId: string) => sessionId.startsWith("direct_");
export const directDigest = (result: DeviceResult) => digest([result.status, result.text]);

// 只有受信应用提供正文。队列用原请求摘要绑定设备、权限、路径、上下文和执行内容。
export class DirectJobs {
	private readonly bindings = new Map<string, { workspace: string; authority: DirectDeviceAuthority }>();

	bind(owner: string, workspace: string, authority: DirectDeviceAuthority) {
		if (this.bindings.has(owner)) conflict();
		this.bindings.set(owner, { workspace, authority });
	}

	private source(owner: string, requestId: string) {
		const binding = this.bindings.get(owner);
		if (!binding || !id.safeParse(requestId).success) conflict();
		const task = taskSchema.safeParse(binding.authority.read(requestId)).data;
		if (!task?.objective.trim() || (task.plan && (task.path || task.previousJobId || task.write))) conflict();
		if (task.write && !task.path) conflict();
		const key = [owner, binding.workspace];
		const sessionId = "direct_" + digest([...key, task.chain]);
		const round = "direct_" + digest([...key, requestId]);
		return { task, sessionId, round, hash: digest([sessionId, round, task]), authority: binding.authority };
	}

	submit(q: DeviceStore, owner: string, requestId: string, ttl: number, lookupOnly = false): DeviceTurnRef | undefined {
		const { task, sessionId, round, hash } = this.source(owner, requestId);
		const ref = { sessionId, round, turnEventId: requestId };
		const prior = q.jobForTurn(owner, ref);
		if (prior) {
			if (prior.requestDigest !== hash) conflict();
			return ref;
		}
		// 崩溃可能发生在轮次登记后、入队前。只允许恢复原来的目标和截止时间。
		const existing = q.accepted(owner, sessionId, round);
		if (lookupOnly) return existing ? ref : undefined;
		if (!this.bindings.get(owner)?.authority.active(requestId)) conflict();
		if (existing) {
			const saved = q.turns().find((t) => t.round === round && t.sessionId === sessionId && t.owner === owner);
			if (!saved || existing.cancelled) conflict();
			this.enqueue(q, saved);
			return ref;
		}
		// 已受理任务按原回执恢复，暂停设备不再接收新任务。
		const device = q.devices(owner).find((d) => d.deviceId === task.deviceId);
		if (!device || device.revoked || (device.lastSeen > 0 && !device.ready.includes(task.agent))) conflict();
		const turn = {
			...ref,
			owner,
			expiresAt: Date.now() + ttl,
			targets: [
				{
					target: hash,
					deviceId: task.deviceId,
					project: task.project,
					agent: task.agent,
					writable: task.write,
					previousJobId: task.previousJobId,
				},
			],
		};
		q.remember(turn);
		this.enqueue(q, turn);
		return ref;
	}

	enqueue(q: DeviceStore, turn: DeviceTurn) {
		const { task, hash, sessionId, round, authority } = this.source(turn.owner, turn.turnEventId);
		if (
			!authority.active(turn.turnEventId) ||
			sessionId !== turn.sessionId ||
			round !== turn.round ||
			turn.targets[0]?.target !== hash
		)
			conflict();
		q.enqueue({
			owner: turn.owner,
			sessionId,
			round,
			turnEventId: turn.turnEventId,
			expiresAt: turn.expiresAt,
			target: hash,
			deviceId: task.deviceId,
			project: task.project,
			agent: task.agent,
			write: task.write,
			approvalRequired: task.write,
			previousJobId: task.previousJobId,
			requestEventId: turn.turnEventId,
			callId: round,
			requestDigest: hash,
		});
	}

	read(job: DeviceJob, requireActive = true): DirectDeviceTask {
		const { task, sessionId, round, hash, authority } = this.source(job.owner, job.turnEventId);
		if (requireActive && !authority.active(job.turnEventId)) conflict();
		if (job.sessionId !== sessionId || job.round !== round || job.requestDigest !== hash) conflict();
		return task;
	}

	result(job: DeviceJob, workspace?: string) {
		const binding = this.bindings.get(job.owner);
		if (!binding || (workspace && binding.workspace !== workspace)) conflict();
		this.read(job, false);
		const result = binding.authority.result(job.turnEventId);
		if (!result || directDigest(result) !== job.resultDigest) conflict();
		return result;
	}

	// 先以同一 ID 幂等落业务账本，再确认队列。任一步中断时，重交只能匹配同一结果。
	deliver(q: DeviceStore, job: DeviceJob, value?: DeviceResult) {
		if (job.state === "result") {
			this.read(job);
			if (!value || directDigest(value) !== job.resultDigest) conflict();
			this.bindings.get(job.owner)!.authority.save(job.turnEventId, { status: value.status, text: value.text });
			this.result(job);
			if (!q.posting(job.jobId, job.resultDigest)) conflict();
		} else if (job.state === "posting") this.result(job);
		else conflict();
		q.delivered(job.jobId, job.receipt!);
	}
}
