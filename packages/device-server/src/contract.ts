// Worker 凭据和任务正文不进入持久化队列。设备名可更新，任务始终绑定配对的设备 ID。

import type { DeviceTurnRef } from "@openagentkit/device-sdk/channel";
import type { DeviceAgent, DeviceRef, DeviceResult, DeviceScope } from "@openagentkit/device-sdk/protocol";

export type {
	DeviceAgent,
	DeviceAssignment,
	DeviceRef,
	DeviceResult,
	DeviceScope,
} from "@openagentkit/device-sdk/protocol";

export type DeviceInfo = DeviceScope & {
	deviceId: string;
	owner: string;
	ready: DeviceAgent[];
	lastSeen: number;
	revoked: boolean;
};
export type DeviceTask = {
	previousJobId?: string;
	owner: string;
	deviceId: string;
	project: string;
	agent: DeviceAgent;
	write: boolean;
	sessionId: string;
	turnEventId: string;
	threadId?: string;
	round: string;
	target: string;
	requestEventId: string;
	callId: string;
	requestDigest: string;
	expiresAt: number;
	approvalRequired: boolean;
};
export type DeviceJob = DeviceTask & {
	jobId: string;
	state: string;
	leaseUntil?: number;
	startedAt?: number;
	resultDigest?: string;
	resultStatus?: DeviceResult["status"];
	receipt?: string;
	outputEventId?: string;
};
export type DeviceTurn = {
	owner: string;
	sessionId: string;
	round: string;
	turnEventId: string;
	expiresAt: number;
	targets: {
		previousJobId?: string;
		target: string;
		deviceId: string;
		agent: DeviceAgent;
		project: string;
		writable: boolean;
	}[];
};
export type DeviceIntent = Omit<DeviceTurn, "turnEventId"> & { clientMessageId: string; promptHash: string };
export type DeviceAcceptance = { turnEventId: string; cancelled: boolean; promptHash?: string };
export type DeviceNotification = { eventId: string; sessionId: string };
export type DeviceRenameResult = "renamed" | "duplicate" | "stale" | "invalid";
export interface DeviceStore {
	close(): void;
	invite(owner: string, scope: DeviceScope): { code: string; expiresAt: number };
	pair(code: string): { deviceId: string; token: string; scope: DeviceScope };
	authenticate(token: string, resultOnly?: boolean): DeviceInfo;
	setDefault(owner: string, deviceId: string, agent: DeviceAgent): void;
	/** 可选。支持改名时，在同一事务中核对成员、有效配对、原名和新名称的唯一性。 */
	rename?(owner: string, deviceId: string, expectedName: string, name: string): DeviceRenameResult;
	devices(owner: string): DeviceInfo[];
	online(device: DeviceInfo): boolean;
	busyDevices(owner: string): ReadonlySet<string>;
	waitForWork(deviceId: string, timeoutMs: number, signal: AbortSignal): Promise<void>;
	revoke(owner: string, deviceId: string): void;
	heartbeat(deviceId: string, ready: DeviceAgent[], ref?: DeviceRef, readOnly?: boolean): { cancelled: boolean };
	stage(intent: DeviceIntent): void;
	releaseUnsent(intent: DeviceIntent): boolean;
	pending(round?: string): DeviceIntent[];
	accepted(owner: string, sessionId: string, round: string): DeviceAcceptance | undefined;
	cancelTurn(owner: string, ref: DeviceTurnRef, beforeStartOnly?: boolean): boolean | "completed";
	remember(turn: DeviceTurn): void;
	turns(): DeviceTurn[];
	forget(round: string): void;
	/** 仅接收已验签的通知身份。首次入库返回 true，已处理的相同通知也不会重新排队。 */
	acceptNotification(eventId: string, sessionId: string): boolean;
	notifications(limit?: number): DeviceNotification[];
	completeNotification(eventId: string): void;
	enqueue(task: DeviceTask): DeviceJob;
	job(owner: string, jobId: string): DeviceJob;
	jobForTurn(owner: string, turn: DeviceTurnRef): DeviceJob | undefined;
	jobs(owner: string, sessionId?: string): DeviceJob[];
	approve(owner: string, jobId: string): DeviceJob;
	cancel(owner: string, jobId: string): DeviceJob;
	/** autoJobId 只来自受信宿主当次复核。仅当领到该写任务时批准，开工前租约过期须重审。 */
	claim(deviceId: string, supportsResume?: boolean, autoJobId?: string): DeviceRef | null;
	acknowledge(deviceId: string, ref: DeviceRef): void;
	reject(deviceId: string, ref: DeviceRef, digest: string): DeviceJob;
	start(deviceId: string, ref: DeviceRef): void;
	result(deviceId: string, ref: DeviceRef, digest: string, status?: DeviceResult["status"]): DeviceJob;
	posting(jobId: string, digest: string): boolean;
	delivered(jobId: string, outputEventId: string): void;
	expire(jobId: string): void;
	sweep(): void;
}
