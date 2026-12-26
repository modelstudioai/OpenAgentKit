import { defineConfig } from "tsup";

// 示例从已构建的公开 SDK 入口取 Worker。产物单独存放，不进入可交付的 SDK tarball。
export default defineConfig({
	entry: ["examples/device-worker-example.ts"],
	outDir: "examples/dist",
	outExtension: () => ({ js: ".mjs" }),
	tsconfig: "tsconfig.dist.json",
	noExternal: ["@openagentkit/device-sdk/worker"],
	format: "esm",
	splitting: false,
	clean: true,
	target: "node24",
});
