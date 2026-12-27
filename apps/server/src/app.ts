import type { LoginExtension } from "./service/shared/auth-sources.ts";

export type { EnterpriseProvider, LoginExtension } from "./service/shared/auth-sources.ts";
export { OidcProvider } from "./service/shared/keycloak-provider.ts";

import type { INestApplication } from "@nestjs/common";
import type { DeviceApplication } from "@openagentkit/device-sdk/channel";
import type { DeviceRoutingPolicy } from "@openagentkit/device-sdk/routing";
import type { ServerConfig } from "./config.ts";
import { createHttpApplication } from "./module/application.ts";
import { createDeviceHost } from "./module/device-host.ts";
import { createManagedRuntime } from "./module/runtime.ts";

/** 初始化 Nest 应用，监听地址和进程信号由宿主负责。 */
export async function createApp(
	config: ServerConfig,
	extensions: readonly LoginExtension[] = [],
	options: { deviceRouting?: DeviceRoutingPolicy; deviceApplication?: DeviceApplication } = {},
): Promise<INestApplication> {
	if ((options.deviceRouting || options.deviceApplication) && !config.deviceWorker)
		throw new Error("注入设备路由策略需要先启用后台设备服务");
	const runtime = await createManagedRuntime(config, extensions, options.deviceRouting, options.deviceApplication);
	const app = await createHttpApplication(runtime.module, runtime.close, runtime.controllers);
	try {
		await options.deviceApplication?.start?.((binding) => createDeviceHost(app, binding));
		return app;
	} catch (error) {
		await app.close();
		throw error;
	}
}

export type { DeviceChannelHost, DeviceTurnRef } from "@openagentkit/device-sdk/channel";
export type { DeviceRoutingDecision, DeviceRoutingInput, DeviceRoutingPolicy } from "@openagentkit/device-sdk/routing";
export type { KitServices } from "./app-env.ts";
export type { ServerConfig } from "./config.ts";
export { loadConfig } from "./config.ts";
export { createDeviceHost };
