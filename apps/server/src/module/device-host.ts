import type { INestApplication } from "@nestjs/common";
import type { DeviceApplicationHost } from "@openagentkit/device-sdk/channel";
import { KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../config.ts";
import { KIT_CONFIG, KIT_DEVICE_HOST } from "../utils/injection-tokens.ts";

import type { DeviceHostFactory } from "./device-runtime.ts";

/** 保留独立的动态入口，普通 Kit 启动与宿主类型导入均不解析可选包。 */
export async function loadDeviceModule() {
	try {
		return await import("./device-runtime.ts");
	} catch (cause) {
		throw new Error("后台设备模块加载失败，请安装与 Kit 版本匹配的 @openagentkit/device-server", { cause });
	}
}

/** 仅受信应用在服务端完成身份映射后创建，不能接受来自模型或页面的 owner。 */
export function createDeviceHost(
	app: INestApplication,
	binding: { owner: string; workspace: string },
): DeviceApplicationHost {
	if (!app.get<ServerConfig>(KIT_CONFIG).deviceWorker) throw new KitError("not_found", "后台设备服务未启用");
	return app.get<DeviceHostFactory>(KIT_DEVICE_HOST)(binding);
}
