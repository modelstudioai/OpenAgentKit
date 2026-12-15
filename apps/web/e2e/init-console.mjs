/** 仅对当前测试的新建 SQLite 建首管，口令不从生产环境或命令行读取。 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const data = resolve(process.env.KIT_DATA_DIR ?? ".");
const rel = relative(resolve(root, ".scratch"), data);
if (
	!rel ||
	rel.startsWith("..") ||
	isAbsolute(rel) ||
	existsSync(data) ||
	process.env.KIT_GATEWAY !== "mock" ||
	process.env.KIT_ENV_FILE !== "off" ||
	process.env.KIT_DATABASE_URL ||
	(process.env.KIT_DB_DRIVER && process.env.KIT_DB_DRIVER !== "sqlite")
)
	throw new Error("仅可初始化本次运行的临时测试库");
const args = process.argv[2] === "src" ? ["--import", "tsx", "src/bin.ts"] : ["dist/bin.js"];
const result = spawnSync(process.execPath, [...args, "accounts", "init", "e2e-admin"], {
	cwd: resolve(root, "apps/server"),
	env: { ...process.env, KIT_DATA_DIR: data, KIT_DB_DRIVER: "sqlite" },
	input: "Test-Console!2026",
});
if (result.status !== 0) throw new Error("测试首管初始化失败");
