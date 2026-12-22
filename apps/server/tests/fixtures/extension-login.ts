/** 仅供回环实窗验收。默认服务入口不加载此模块。 */

import { createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { ExampleProvider } from "./example-provider.ts";

const config = loadConfig(process.env);
const issuer = process.env.TEST_ISSUER!;
if (new URL(issuer).hostname !== "127.0.0.1") throw new Error("仅允许回环模拟");
const provider = new ExampleProvider(issuer, `http://localhost:${config.port}`, process.env.TEST_SECRET!);
const app = await createApp(config, [
	{
		id: "example",
		label: "Example Login",
		roles: ["member", "admin"],
		automatic: process.env.TEST_AUTOMATIC === "true" ? ["member"] : undefined,
		provider,
	},
]);
await app.listen(config.port, "127.0.0.1");
