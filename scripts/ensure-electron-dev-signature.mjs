#!/usr/bin/env node
/**
 * macOS 15 会立刻杀掉没有签名的 Electron 开发二进制，electron-vite 只留下退出码 1。
 * 这里只给 node_modules 里的开发用 Electron.app 做临时 ad-hoc 签名。
 * 不使用苹果证书，也不改变安装包的 identity: null。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") process.exit(0);

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(join(root, "apps/desktop/package.json"));
const app = join(dirname(require.resolve("electron/package.json")), "dist/Electron.app");
if (!existsSync(app)) {
	console.error("[desktop] 找不到 Electron.app。请先安装依赖。");
	process.exit(1);
}

if (spawnSync("codesign", ["-dv", app], { encoding: "utf8" }).status === 0) process.exit(0);

console.log("[desktop] 开发用 Electron 没有签名，macOS 会直接结束窗口。正在做临时签名…");
const signed = spawnSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
if (signed.status !== 0) {
	console.error(`[desktop] 临时签名失败。可手动执行：codesign --force --deep --sign - ${app}`);
	process.exit(signed.status ?? 1);
}
