import type { DeviceAgent } from "./agent.js";

export type { DeviceAgent } from "./agent.js";
export interface DeviceScope {
	name: string;
	project: string;
	agents: DeviceAgent[];
	defaultAgent: DeviceAgent;
	write: boolean;
	/** 仅在允许写入的邀请中可设置。需本机再次明确选择自动写入。 */
	autoWrite?: true;
}
export interface DeviceRef {
	jobId: string;
	lease: string;
}
export interface DeviceAssignment extends DeviceRef {
	/** 仅使用宿主显式提供的无工具规划器。 */
	plan?: true;
	/** Kit 复核通过的原作业引用。原生线程身份只能由设备从私有记录中恢复。 */
	previousJobId?: string;
	deviceId: string;
	project: string;
	agent: DeviceAgent;
	objective: string;
	path?: string;
	write: boolean;
	expiresAt: number;
}
export interface DeviceResult {
	status: "done" | "failed" | "unknown" | "cancelled";
	text: string;
}
