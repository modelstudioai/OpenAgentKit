import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureDevElectronBinary } from "./ensure-electron-dev-signature.mjs";

test("非 macOS 不下载也不检查 Electron", () => {
	assert.equal(
		ensureDevElectronBinary({
			platform: "linux",
			appPath: "/missing/Electron.app",
			exists: () => false,
			install: () => {
				throw new Error("不应下载");
			},
		}),
		"skip",
	);
});

test("签名前先下载缺失的 Electron 二进制", () => {
	let present = false;
	let downloads = 0;
	assert.equal(
		ensureDevElectronBinary({
			platform: "darwin",
			appPath: "/Electron.app",
			exists: () => present,
			install: () => {
				downloads += 1;
				present = true;
				return 0;
			},
		}),
		"installed",
	);
	assert.equal(downloads, 1);
	assert.equal(
		ensureDevElectronBinary({
			platform: "darwin",
			appPath: "/Electron.app",
			exists: () => true,
			install: () => {
				throw new Error("已有二进制时不应再下载");
			},
		}),
		"ready",
	);
});

test("下载后仍然没有二进制就失败", () => {
	assert.throws(
		() =>
			ensureDevElectronBinary({
				platform: "darwin",
				appPath: "/Electron.app",
				exists: () => false,
				install: () => 1,
			}),
		/Electron\.app/,
	);
});
