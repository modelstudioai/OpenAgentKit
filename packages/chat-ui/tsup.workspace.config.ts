import { fileURLToPath } from "node:url";
import { defineConfig } from "tsup";

export default defineConfig({
	entry: ["src/workspace.ts"],
	format: ["esm"],
	dts: true,
	sourcemap: true,
	clean: false,
	target: "es2022",
	external: ["react", "react-dom"],
	// 在打包依赖图展开前选择纯文本默认实现。单文件宿主不应因一个永远不用的分支打入 Mermaid。
	esbuildPlugins: [
		{
			name: "workspace-text",
			setup(build) {
				build.onResolve({ filter: /^(\.\.\/)+(markdown|code-highlighter)\/index\.tsx$/ }, () => ({
					path: fileURLToPath(new URL("./src/workspace-text.tsx", import.meta.url)),
				}));
			},
		},
	],
});
