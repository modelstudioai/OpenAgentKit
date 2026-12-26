import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { testConfig } from "./helpers/config.ts";

const load = vi.hoisted(() =>
	vi.fn(() => {
		throw new Error("测试中没有安装可选设备包");
	}),
);
vi.mock("@openagentkit/device-server", () => load());

it("未安装设备包时，普通启动不解析该包，显式启用时报告缺少的包", async () => {
	const root = await mkdtemp(join(tmpdir(), "kit-optional-"));
	const env = { KIT_GATEWAY: "mock", KIT_DATA_DIR: join(root, "kit") };
	try {
		const config = testConfig(env);
		const app = await createApp(config);
		await app.close();
		await expect(createApp(config, [], { deviceRouting: () => ({ reject: "invalid_request" }) })).rejects.toThrow(
			"需要先启用后台设备服务",
		);
		expect(load).not.toHaveBeenCalled();
		await expect(createApp(testConfig({ ...env, KIT_DEVICE_WORKER_DIR: join(root, "queue") }))).rejects.toThrow(
			"@openagentkit/device-server",
		);
		expect(load).toHaveBeenCalled();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
