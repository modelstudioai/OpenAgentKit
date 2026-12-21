import { env } from "node:process";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";
import { resolveServerDevOrigin } from "../../scripts/dev-web-port.ts";

export default defineConfig({
	plugins: [vue(), tailwindcss()],
	server: {
		port: 5175,
		// 固定端口：E2E 的 baseURL 依赖它，不能被 Vite 自动改成 5176。
		strictPort: true,
		proxy: { "/api": resolveServerDevOrigin(env.PORT) },
	},
	build: { outDir: "dist", sourcemap: true },
});
