import type { DeviceAgent } from "./agent.js";

export type { DeviceAgent } from "./agent.js";

/** 设备标识只用于提交时缩小本人配对范围。agent 和 channel 仅由可信服务端适配器传入。 */
export interface DeviceSubmission {
	sessionId: string;
	text: string;
	clientMessageId: string;
	previousJobId?: string;
	deviceId?: string;
	agent?: DeviceAgent;
	/** 可信渠道已核验并提取正文，即使没有指定执行器也不再解析前缀。 */
	channel?: true;
}

/** 单轮投影。策略只看展示名、状态和不透明引用，不接收设备 ID、凭据、真实路径或写权限。 */
export type DeviceRoutingTarget = Readonly<{
	target: string;
	device: string;
	project: string;
	agent: DeviceAgent;
	isDefault: boolean;
	online: boolean;
	ready: boolean;
	/** 仅供明确要求空闲设备时收窄候选。没有该字段时不可推断空闲。 */
	busy?: boolean;
}>;

export type DeviceRoutingInput = Readonly<{
	text: string;
	targets: readonly DeviceRoutingTarget[];
	previousTarget?: string;
	explicitAgent?: DeviceAgent;
	/** 渠道已提取任务，策略应原样保留 text 和已解析的执行器选择。 */
	channel?: true;
}>;

export type DeviceRoutingDecision = {
	/** 向模型展示的引用列表。allowed 只能进一步缩小实际允许的集合。 */
	targets: readonly string[];
	allowed?: readonly string[];
	request: string;
	instructions?: string;
	explicitAgent?: DeviceAgent;
	/** 与当前中继同机的候选引用。 */
	relayTarget?: string;
};

export type DeviceRoutingPolicy = (
	input: DeviceRoutingInput,
) => DeviceRoutingDecision | { reject: "conflict" | "invalid_request" };
