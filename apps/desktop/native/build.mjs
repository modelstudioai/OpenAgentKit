import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

if (process.platform === "darwin" && process.arch === "arm64") {
	mkdirSync("out/native", { recursive: true });
	const headers = process.env.NODE_INCLUDE_DIR || join(dirname(process.execPath), "../include/node");
	const result = spawnSync(
		"xcrun",
		[
			"clang++",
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
			"native/pixel-input.mm",
			"-o",
			"out/native/pixel-input.node",
		],
		{ stdio: "inherit" },
	);
	if (result.status !== 0) throw Error("无法编译 Mac 输入模块，请检查 Xcode 命令行工具与 Node 头文件");
}
