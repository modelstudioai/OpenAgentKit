import type { DeviceAgent } from "./agent.js";

export type { DeviceAgent } from "./agent.js";

/** 所有绑定由受信服务端配置提供。account、sender 取同一租户中同一类型的成员 ID。 */
export type ChannelIdentity = { tenant: string; account: string; workspace: string; owner: string };
export type ChannelSettings = ChannelIdentity;
export type ChannelRef = { room: string; messageId: string };
export type ChannelMessage = ChannelRef & {
	tenant: string;
	sender: string;
	sequence: number;
	text: string;
	replyTo?: string;
	kind: "member" | "bot";
	/** 由受信适配器从原消息提取的业务依据。只以摘要参与一致性校验。 */
	proof?: Readonly<Record<string, string | boolean | number>>;
};
export type ChannelLookup = ChannelRef & { intent: string; digest: string };

/** 服务端仅从已登录账号回读事件。原消息的引用关系和顺序必须来自渠道端。 */
export interface DeviceChannelAdapter {
	current(): Promise<ChannelIdentity & { principal: "member" | "bot" | "anonymous" | "shared"; active: boolean }>;
	original(ref: ChannelRef): Promise<ChannelMessage | null>;
	send(input: ChannelRef & { intent: string; text: string }): Promise<void>;
	find(input: ChannelLookup): Promise<ChannelMessage | null>;
}

export type ChannelPhase =
	| "awaiting_takeover"
	| "dispatching"
	| "submitted"
	| "posting"
	| "delivered"
	| "cancelling"
	| "cancelled";
export type ChannelRecord = ChannelRef & {
	id: string;
	sessionId: string;
	phase: ChannelPhase;
	sequence: number;
	agent?: DeviceAgent;
	parentId?: string;
	round?: string;
	turnEventId?: string;
	jobId?: string;
	receivedId?: string;
};

export type ChannelRoute = { mode: "self" | "takeover"; text: string; agent?: DeviceAgent };
export type ChannelPolicyInput = {
	identity: Readonly<ChannelIdentity>;
	message: Readonly<ChannelMessage>;
	previous?: Readonly<Pick<ChannelRecord, "id" | "agent" | "jobId">>;
};
export type ChannelReview = ChannelPolicyInput & {
	text: string;
	outcome: "none" | "done" | "failed" | "unknown" | "cancelled";
};

/** 由宿主任命的业务策略。只可拒绝、要求接手或提出任务，不能授予设备权限或直接发送。 */
export interface DeviceChannelPolicy {
	route(input: ChannelPolicyInput): ChannelRoute | null;
	review(input: ChannelReview): "approval" | "private";
}

/** 服务端在完成应用身份认证后绑定成员与空间。业务宿主不得自行指定其他成员或回填内容。 */
export type DeviceTurnRef = { sessionId: string; round: string; turnEventId: string };
type Accepted = Pick<DeviceTurnRef, "round" | "turnEventId">;
type DeviceSubmission = import("./routing.js").DeviceSubmission;

export interface DeviceChannelHost {
	authorize(sessionId: string): Promise<{ owner: string; workspace: string }>;
	submit(input: DeviceSubmission, onRejectedBeforeSend: () => void): Promise<Accepted>;
	/** 工作台对账可显式取回已关闭的受理引用，以终结未决状态。该引用不能重新派单。 */
	recover(input: DeviceSubmission, includeClosed?: boolean): Promise<Accepted | undefined>;
	preview(turn: DeviceTurnRef): Promise<{ text: string; outcome: ChannelReview["outcome"]; jobId?: string }>;
	/** 已取消或没有可执行作业时完成。原轮已交付则返回 completed，状态未明时抛错等待对账。 */
	cancel(turn: DeviceTurnRef): Promise<undefined | "completed">;
}

/** 直派只能由已绑定的业务宿主发起。链标识用于同设备续接，不能充当 MA 会话。 */
export interface DirectDeviceTask {
	chain: string;
	deviceId: string;
	project: string;
	agent: DeviceAgent;
	objective: string;
	path?: string;
	write: boolean;
	previousJobId?: string;
	plan?: true;
}

/** 正文留在应用账本。读取时核对原任务，提交按原请求幂等保存，失败抛错等待设备重交。 */
export interface DirectDeviceAuthority {
	/** 同步检查当前业务轮次和取消标记。只有仍有效的任务才能入队或开工。 */
	active(id: string): boolean;
	read(id: string): DirectDeviceTask | undefined;
	result(id: string): import("./protocol.js").DeviceResult | undefined;
	save(id: string, result: import("./protocol.js").DeviceResult): void;
}

/** 绑定一个受信租户与成员的云业务。不能领取、授予开工或直接回填。 */
export interface DeviceApplicationHost extends DeviceChannelHost {
	bindDirect?(
		authority: DirectDeviceAuthority,
	): (requestId: string, lookupOnly?: boolean) => Promise<DeviceTurnRef | undefined>;
	/** 仅撤回未获许可的原作业。开工抢先落库时由 Kit 拒绝。 */
	cancelUnstarted?(turn: DeviceTurnRef): Promise<undefined | "completed">;
	/** 仅在原始成功回执中核对给定标记，不向宿主披露工具原文。 */
	verifyResult?(turn: DeviceTurnRef, jobId: string, deviceId: string, expected: string): Promise<boolean>;
	openSession(agentSlug: string): Promise<string>;
	devices(): Promise<(import("./client.js").DeviceInfo & { online: boolean })[]>;
	locate(path: string): Promise<string[]>;
	status(
		turn: DeviceTurnRef,
	): Promise<{ state: string; jobId: string; deviceId: string; agent: string; write: boolean } | undefined>;
}
export type ApplicationDevice = Readonly<{ owner: string; deviceId: string }>;
export interface DeviceApplication {
	/** 仅由受信应用单独授权。配对、页面连接与成员操作均不自动开启应用通道。 */
	deviceChannel?: {
		accepts(device: ApplicationDevice): boolean;
		exchange(device: ApplicationDevice, input: unknown, signal: AbortSignal): Promise<unknown>;
	};
	invoke(owner: string, action: string, input: unknown): Promise<unknown>;
	start?(bind: (identity: { owner: string; workspace: string }) => DeviceApplicationHost): Promise<void>;
	close?(): Promise<void>;
}
