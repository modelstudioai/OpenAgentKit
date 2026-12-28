import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { Arch } from "electron-builder";

const output = "out/native/pixel-input.node";

function checkArm64(path, run = spawnSync) {
	const result = run("xcrun", ["lipo", "-verify_arch", "arm64", path]);
	if (result.status !== 0) throw Error(`缺少可用于 Apple Silicon 的桌面输入模块：${path}`);
}

// 同一次 Mac 构建会打两份 dmg，构建机的 Node 也可能在 Rosetta 下运行。
export function buildNative(run = spawnSync) {
	mkdirSync("out/native", { recursive: true });
	const headers = process.env.NODE_INCLUDE_DIR || join(dirname(process.execPath), "../include/node");
	const result = run(
		"xcrun",
		[
			"clang++",
			"-arch",
			"arm64",
			"-std=c++17",
			"-fobjc-arc",
			"-O2",
			"-bundle",
			"-undefined",
			"dynamic_lookup",
			"-I",
			headers,
			"-framework",
			"ApplicationServices",
			"-framework",
			"AppKit",
			"-framework",
			"Carbon",
			"native/pixel-input.mm",
			"-o",
			output,
		],
		{ stdio: "inherit" },
	);
	if (result.status !== 0) throw Error("无法编译 Mac 输入模块，请检查 Xcode 命令行工具与 Node 头文件");
	checkArm64(output, run);
}

// 在生成安装包前再次检查最终的解包位置，避免仅检查编译目录而漏掉复制规则变更。
export function afterPack({ electronPlatformName, arch, packager, appOutDir }) {
	if (electronPlatformName !== "darwin" || arch !== Arch.arm64) return;
	checkArm64(join(packager.getResourcesDir(appOutDir), "app.asar.unpacked", output));
}

if (import.meta.main && process.platform === "darwin") buildNative();
