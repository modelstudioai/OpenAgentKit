import { defineConfig } from "electron-vite";
import { resolveDesktopPublicBaseUrl } from "../../scripts/desktop-release.mjs";

export default defineConfig(({ command }) => {
	const apiBaseUrl = resolveDesktopPublicBaseUrl(command === "serve" ? "development" : "production");
	const define = {
		__KIT_DESKTOP_SERVER_URL__: JSON.stringify(apiBaseUrl),
		__KIT_DESKTOP_DEV_API__: JSON.stringify(command === "serve" ? apiBaseUrl : ""),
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
