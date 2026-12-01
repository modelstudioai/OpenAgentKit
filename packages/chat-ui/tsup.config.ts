import { defineConfig } from "tsup";
export default defineConfig({
	entry: ["src/index.ts"],
	format: ["esm"],
	dts: true,
	sourcemap: true,
	clean: true,
	target: "es2022",
	external: ["react", "react-dom"],
	// APNG 动效资源（深度思考思考中动图）：以文件形式产出 dist 并把 import 解析为相对 URL。
	loader: { ".apng": "file" },
});
