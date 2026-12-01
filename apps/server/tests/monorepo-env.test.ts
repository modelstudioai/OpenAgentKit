import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
	isMissingLoaderModule,
	isRepoServerEntry,
	rejectPlaceholderAdminToken,
	rejectPlaceholderAdminTokenUnlessDevelopment,
} from "../src/monorepo-env.ts";

describe("monorepo env loader errors", () => {
	it("只有 error.url 等于加载器地址时才回退", () => {
		const loaderUrl = new URL("file:///repo/scripts/load-env.mjs");
		expect(isMissingLoaderModule({ code: "ERR_MODULE_NOT_FOUND", url: loaderUrl.href }, loaderUrl)).toBe(true);
		expect(
			isMissingLoaderModule(
				{
					code: "ERR_MODULE_NOT_FOUND",
					message: "Cannot find package 'dotenv' imported from /repo/scripts/load-env.mjs",
				},
				loaderUrl,
			),
		).toBe(false);
		expect(isMissingLoaderModule({ code: "ERR_MODULE_NOT_FOUND", url: "file:///other.mjs" }, loaderUrl)).toBe(false);
	});

	it("依赖缺失即使消息含有 load-env.mjs 也不当成加载器缺失", async () => {
		const directory = mkdtempSync(join(tmpdir(), "kit-loader-"));
		const file = join(directory, "load-env.mjs");
		writeFileSync(file, "import 'kit-dotenv-not-installed';\n");
		const loaderUrl = pathToFileURL(file);
		try {
			await import(loaderUrl.href);
			expect.fail("缺少的依赖应该抛出");
		} catch (error) {
			expect(error).toMatchObject({ code: "ERR_MODULE_NOT_FOUND" });
			expect(String((error as { message?: string }).message)).toContain("load-env.mjs");
			expect(isMissingLoaderModule(error, loaderUrl)).toBe(false);
		}
	});

	it("平台环境里的 change-me 被生产入口拒绝，其他令牌保留", () => {
		expect(() => rejectPlaceholderAdminToken({ ADMIN_TOKEN: " change-me " })).toThrow(/change-me/);
		expect(() => rejectPlaceholderAdminToken({ ADMIN_TOKEN: "platform-token" })).not.toThrow();
		expect(() => rejectPlaceholderAdminToken({})).not.toThrow();
	});

	it("只有 development 可以沿用占位令牌", () => {
		expect(() =>
			rejectPlaceholderAdminTokenUnlessDevelopment({ KIT_ENV: "development", ADMIN_TOKEN: "change-me" }),
		).not.toThrow();
		expect(() => rejectPlaceholderAdminTokenUnlessDevelopment({ ADMIN_TOKEN: "change-me" })).toThrow(/change-me/);
		expect(() =>
			rejectPlaceholderAdminTokenUnlessDevelopment({ KIT_ENV: "production", ADMIN_TOKEN: "change-me" }),
		).toThrow(/change-me/);
	});

	it("只有 apps/server 下的入口才读取仓库配置", () => {
		expect(isRepoServerEntry("/repo/apps/server/dist/bin.js", "/repo")).toBe(true);
		expect(isRepoServerEntry("/repo/apps/server/src/bin.ts", "/repo")).toBe(true);
		expect(isRepoServerEntry("/repo/release/server/dist/bin.js", "/repo")).toBe(false);
		expect(isRepoServerEntry("/repo/.scratch/releases/kit-1/server/dist/bin.js", "/repo")).toBe(false);
		expect(isRepoServerEntry("D:\\repo\\apps\\server\\dist\\bin.js", "D:\\repo", path.win32)).toBe(true);
		expect(isRepoServerEntry("D:\\repo\\release\\server\\dist\\bin.js", "D:\\repo", path.win32)).toBe(false);
	});
});
