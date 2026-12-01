import { defineConfig } from "electron-vite";
import { resolveDesktopPublicBaseUrl } from "../../scripts/desktop-release.mjs";

export default defineConfig(({ command }) => {
	const apiBaseUrl = resolveDesktopPublicBaseUrl(command === "serve" ? "development" : "production");
	const define = { __KIT_DESKTOP_SERVER_URL__: JSON.stringify(apiBaseUrl) };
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
		main: { define, ...cjs },
		preload: { define, ...cjs },
		renderer: { define },
	};
});
