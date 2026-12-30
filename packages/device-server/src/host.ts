import type { DeviceIntent, DeviceJob, DeviceResult, DeviceTurn } from "./contract.js";

export type SubmissionKey = Pick<DeviceIntent, "owner" | "sessionId" | "round" | "clientMessageId">;
export type DeviceRequest = {
	requestEventId: string;
	callId: string;
	threadId?: string;
	task: { round: string; target: string; objective: string; path?: string; write?: boolean };
};
export type DeviceOutput = { output: string; is_error: boolean };

/** 受信宿主负责会话身份、额度、原始待办和历史。路由策略不能获得此接口。 */
export interface DeviceDispatchHost {
	requireActive(owner: string): Promise<void>;
	/** 受信宿主核验写入意图、原轮和目标后返回同步复核函数。证据不足或已中断时不返回作业 ID。
	 * 无候选或复核失效时，同一长轮询可再次请求预览。预览不得批准作业，断线后丢弃迟到结果。 */
	approveNextWrite?(
		owner: string,
		deviceId: string,
		signal: AbortSignal,
	): Promise<(() => string | undefined) | undefined>;
	authorize(owner: string, sessionId: string): Promise<void>;
	readyToSend(sessionId: string): Promise<void>;
	/** 真正发出请求前必须调用 beforeSend，之后失败一律待核对。 */
	send(
		owner: string,
		sessionId: string,
		text: string,
		clientMessageId: string,
		beforeSend: () => void,
	): Promise<string>;
	recoverSubmission(entry: SubmissionKey, hash?: string, request?: string): Promise<string | undefined>;
	/** undefined 表示证据不完整，只能等下一次核对。 */
	discover(turn: DeviceTurn): Promise<DeviceRequest | "ended" | undefined>;
	/** 取消后只用撤销前冻结的原提示摘要核对中断目标，不能据此签发执行许可。 */
	verify(job: DeviceJob, cancellationHash?: string): Promise<DeviceRequest | "ended" | undefined>;
	interrupt(owner: string, sessionId: string, original?: DeviceJob): Promise<void>;
	/** 只读降权时，在会话互斥区内调用一次 beforeInterrupt，成功后才可中断。调用尚未入队时没有 original。 */
	interruptPending?(turn: DeviceTurn, beforeInterrupt: () => Promise<void>, original?: DeviceJob): Promise<void>;
	encode(job: DeviceJob, result: DeviceResult): DeviceOutput;
	/** 在宿主唯一回填锁内重新核验。仅当 reserve 成功才能真正发出请求。 */
	submitResult(
		job: DeviceJob,
		output: DeviceOutput,
		validate: () => Promise<void>,
		reserve: () => boolean,
	): Promise<void>;
	receipt(job: DeviceJob): Promise<string | undefined>;
}
