import { defineConfig } from "tsup";

// 生产 Worker 独立构建，既不引入具体驱动，也不依赖 SDK 的其他入口。
export default defineConfig({
	entry: ["src/worker.ts"],
	outExtension: () => ({ js: ".mjs" }),
	format: "esm",
	splitting: false,
	dts: true,
	clean: true,
	target: "node24",
});
