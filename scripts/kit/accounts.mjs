/** 显式选定部署模式，沿用启动器的数据库路径，运维命令无需访问 Keycloak。 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadLocalEnv } from "../load-env.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const [mode, ...args] = process.argv.slice(2);
if (!["development", "production"].includes(mode)) throw new Error("须先指定 development 或 production");
const { env } = loadLocalEnv({ root, defaultMode: mode, env: { ...process.env, KIT_ENV: mode }, migrate: false });
const result = spawnSync(process.execPath, ["--import", "tsx", "src/bin.ts", "accounts", ...args], {
	cwd: fileURLToPath(new URL("../../apps/server", import.meta.url)),
	env: { ...env, KIT_ENV_FILE: "off", KIT_SSO_ENABLED: "false", KIT_GATEWAY: "mock" },
	stdio: "inherit",
});
process.exitCode = result.status ?? 1;
