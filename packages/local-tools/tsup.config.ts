import { defineConfig } from "tsup";

export default defineConfig({
	entry: {
		index: "src/index.ts",
		"search-worker": "src/search-worker.ts",
		"bash-job-worker": "src/tools/bash/job-worker.ts",
	},
	format: ["esm"],
	dts: { entry: "src/index.ts" },
	sourcemap: true,
	clean: true,
	target: "node24",
});
