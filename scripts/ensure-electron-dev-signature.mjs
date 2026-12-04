#!/usr/bin/env node
/**
 * macOS 15 会立刻杀掉没有签名的 Electron 开发二进制，electron-vite 只留下退出码 1。
 * Electron 45 的安装阶段不一定下载二进制，签名前先补齐，再给开发用 Electron.app 做临时 ad-hoc 签名。
 * 不使用苹果证书，也不改变安装包的 identity: null。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

export function electronAppPath() {
	const require = createRequire(join(root, "apps/desktop/package.json"));
	return join(dirname(require.resolve("electron/package.json")), "dist/Electron.app");
}

/** darwin 上二进制缺失时先执行 Electron 自带的 install.js。其他系统不检查。 */
export function ensureDevElectronBinary({ platform, appPath, exists, install }) {
	if (platform !== "darwin") return "skip";
	if (exists(appPath)) return "ready";
	const status = install();
	if (status !== 0 || !exists(appPath)) throw new Error("找不到 Electron.app。请先安装依赖。");
	return "installed";
}

function signDevElectron(appPath) {
	if (spawnSync("codesign", ["-dv", appPath], { encoding: "utf8" }).status === 0) return;
	console.log("[desktop] 开发用 Electron 没有签名，macOS 会直接结束窗口。正在做临时签名…");
	const signed = spawnSync("codesign", ["--force", "--deep", "--sign", "-", appPath], { stdio: "inherit" });
	if (signed.status !== 0) {
		throw new Error(`临时签名失败。可手动执行：codesign --force --deep --sign - ${appPath}`);
	}
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && process.platform === "darwin") {
	try {
		const appPath = electronAppPath();
		const installScript = join(dirname(appPath), "..", "install.js");
		ensureDevElectronBinary({
			platform: process.platform,
			appPath,
			exists: existsSync,
			install: () => {
				console.log("[desktop] 开发用 Electron 还没下载，正在准备二进制…");
				return spawnSync(process.execPath, [installScript], { stdio: "inherit" }).status ?? 1;
			},
		});
		signDevElectron(appPath);
	} catch (error) {
		console.error(`[desktop] ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}
}
