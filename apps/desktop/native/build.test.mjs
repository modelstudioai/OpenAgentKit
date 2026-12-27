import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { Arch } from "electron-builder";
import { afterPack, buildNative } from "./build.mjs";

test("Mac 桌面输入模块显式编译为 arm64，架构核验失败立即中断构建", () => {
	const calls = [];
	assert.throws(
		() =>
			buildNative((_command, args) => {
				calls.push(args);
				return { status: args[0] === "clang++" ? 0 : 1 };
			}),
		/Apple Silicon/,
	);
	assert.deepEqual(calls[0].slice(0, 3), ["clang++", "-arch", "arm64"]);
	assert.deepEqual(calls[1], ["lipo", "-verify_arch", "arm64", calls[0].at(-1)]);
});

test("打包后只检查 Apple Silicon 应用内的原生模块，缺失时报错", () => {
	const context = {
		appOutDir: "not-an-app",
		packager: { getResourcesDir: (folder) => join(folder, "Contents", "Resources") },
		electronPlatformName: "darwin",
	};
	afterPack({ ...context, arch: Arch.x64 });
	afterPack({ ...context, arch: Arch.arm64, electronPlatformName: "win32" });
	assert.throws(() => afterPack({ ...context, arch: Arch.arm64 }), /app\.asar\.unpacked.*pixel-input\.node/);
});
