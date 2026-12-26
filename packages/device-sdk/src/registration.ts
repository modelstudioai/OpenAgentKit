// OpenAgentKit 本机 Agent 注册与候选投影，供独立宿主通过版本化公开入口使用。
// SPDX-License-Identifier: Apache-2.0

import { isDeviceAgent } from "./agent.js";

const targetId = /^[a-zA-Z0-9_:\-+=./]{1,220}$/u;

/** 可选的宿主委派入口。仅在独立执行 Agent 的发布计划中使用，不改变 Kit 会话工具组。 */
export function localAgentFunction() {
	return {
		type: "function" as const,
		name: "run_local_agent",
		description: "将确需在本地执行的任务委派给本轮 targets 中的设备，设备会核对用户提到的文件路径。",
		parameters: {
			type: "object",
			additionalProperties: false,
			required: ["round", "target", "objective"],
			properties: {
				round: { type: "string" },
				target: { type: "string" },
				objective: { type: "string" },
				path: { type: "string", description: "用户指向的一个本地文件或目录线索" },
				write: { type: "boolean", description: "用户明确要求修改文件时为 true" },
			},
		},
	};
}

/** 由宿主从已授权清单投影。设备内部 ID 仅用于确定中继本机，不向 MA 转发路径或连接信息。 */
export function localAgentTargets(
	allowed: readonly {
		target: string;
		device: string;
		deviceName: string;
		agent: string;
		project: string;
		online: boolean;
		ready: boolean;
	}[],
	relayDeviceId?: string,
) {
	const seen = new Set<string>();
	return allowed.map(({ target, device, deviceName, agent, project, online, ready }) => {
		if (typeof target !== "string" || !targetId.test(target) || seen.has(target))
			throw new Error("执行目标标识无效或重复");
		if (!isDeviceAgent(agent)) throw new Error("执行器标识无效");
		seen.add(target);
		return {
			target,
			device: deviceName,
			project,
			agent,
			online,
			ready,
			...(relayDeviceId && { local: device === relayDeviceId }),
		};
	});
}
