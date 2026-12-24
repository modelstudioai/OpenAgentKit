import { defineConfig } from "electron-vite";
import { resolveDesktopPublicBaseUrl } from "../../scripts/desktop-release.mjs";
import { validComputerUseRelease } from "./src/main/computer-use-install.ts";

export default defineConfig(({ command }) => {
	const apiBaseUrl = resolveDesktopPublicBaseUrl(command === "serve" ? "development" : "production");
	const url = process.env.KIT_FREEFALL_RUNTIME_URL?.trim();
	const sha256 = process.env.KIT_FREEFALL_RUNTIME_SHA256?.trim();
	const release = url || sha256 ? { url: url ?? "", sha256: sha256 ?? "" } : undefined;
	if (release && !validComputerUseRelease(release))
		throw new Error("Freefall 发布配置必须同时提供 HTTPS 下载地址和小写 SHA-256 校验值");
	const define = {
		__KIT_DESKTOP_SERVER_URL__: JSON.stringify(apiBaseUrl),
		__KIT_DESKTOP_DEV_API__: JSON.stringify(command === "serve" ? apiBaseUrl : ""),
		__KIT_COMPUTER_USE_RELEASE__: JSON.stringify(release ?? null),
	};
	// 沙箱 preload 只能稳定加载 CJS。包本身是 type:module，所以产物用 .cjs，
	// 避免 Electron 把 .js 当成 ESM。
	const cjs = {
		build: {
			rolldownOptions: {
				output: { format: "cjs" as const, entryFileNames: "[name].cjs" },
			},
		},
	};
	return {
		main: {
			define,
			build: {
				externalizeDeps: false,
				rolldownOptions: {
					...cjs.build.rolldownOptions,
					input: { index: "src/main/index.ts", "local-worker": "src/main/local-worker.ts" },
				},
			},
		},
		preload: { define, ...cjs },
		// 5173–5175 是体验页、管理端和 Vue 体验页。失败说明页避开它们。
		renderer: { define, server: { port: 5176 } },
	};
});
