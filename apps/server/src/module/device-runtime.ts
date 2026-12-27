import type { DeviceApplication, DeviceApplicationHost } from "@openagentkit/device-sdk/channel";
import type { DeviceRoutingPolicy } from "@openagentkit/device-sdk/routing";
import { openDeviceServer } from "@openagentkit/device-server";
import type { ServerConfig } from "../config.ts";
import { DeviceApplicationController } from "../controller/staff/device-application.ts";
import { DeviceJobsController } from "../controller/staff/device-jobs.ts";
import { DeviceWorkerController } from "../controller/staff/device-worker.ts";
import type { ProviderGateway } from "../gateway/types.ts";
import type { SessionHistoryService } from "../service/shared/session/session-history.ts";
import type { UsageAccountingService } from "../service/shared/usage/usage-accounting.ts";
import { KitDispatchHost } from "../service/staff/device-adapter.ts";
import { DeviceHost } from "../service/staff/device-host.ts";
import type { KitSessionService } from "../service/staff/kit-sessions.ts";

export type DeviceHostFactory = (binding: { owner: string; workspace: string }) => DeviceApplicationHost;

export const deviceControllers = [DeviceJobsController, DeviceWorkerController];

export const applicationControllers = [...deviceControllers, DeviceApplicationController];

/** 仅在显式启用时创建。调度权先于侧库取得，在停止调度与关闭侧库之后释放。 */
export function openDevices(
	config: NonNullable<ServerConfig["deviceWorker"]>,
	policy?: DeviceRoutingPolicy,
	application?: DeviceApplication,
) {
	const server = openDeviceServer(config);
	let ownerHost: DeviceHostFactory | undefined;
	let closed = false;
	return {
		queue: server.queue,
		controllers: application ? applicationControllers : deviceControllers,
		createDispatch(
			sessions: KitSessionService,
			gateway: ProviderGateway,
			history: SessionHistoryService,
			accounting: UsageAccountingService,
		) {
			const host = new KitDispatchHost(sessions, gateway, history, accounting);
			const service = server.start(host, policy);
			ownerHost = (binding) => new DeviceHost(binding, service, history, gateway, sessions);
			return service;
		},
		createHost(binding: Parameters<DeviceHostFactory>[0]) {
			if (!ownerHost || closed) throw new Error("后台设备服务未就绪");
			return ownerHost(binding);
		},
		async close() {
			if (closed) return;
			closed = true;
			try {
				await application?.close?.();
			} finally {
				await server.close();
			}
		},
	};
}
