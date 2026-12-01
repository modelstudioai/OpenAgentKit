import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openKitServices } from "./services/index.ts";

const config = loadConfig({
	...process.env,
	KIT_GATEWAY: "mock",
	KIT_DB_DRIVER: "sqlite",
	KIT_DATA_DIR: join(process.cwd(), ".data-openapi"),
	// 仅用于离线生成接口描述，生成过程不会请求 Realm。
	KIT_OIDC_ISSUER: "https://openapi.invalid/realms/kit",
	KIT_OIDC_CLIENT_ID: "kit-web",
	KIT_OIDC_AUDIENCE: "kit-api",
});
const services = await openKitServices(config);
try {
	const response = await createApp(services).request("/openapi.json");
	const document = await response.json();
	writeFileSync(join(process.cwd(), "openapi.json"), `${JSON.stringify(document, null, 2)}\n`);
	console.warn(
		`openapi.json written (${Object.keys((document as { paths: Record<string, unknown> }).paths ?? {}).length} paths)`,
	);
} finally {
	await services.close();
}
