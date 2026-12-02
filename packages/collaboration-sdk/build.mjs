import { build } from "esbuild";

// Workers use URLs relative to their bundled entry. Each entry is self-contained in the SDK tarball.
const bundle = { bundle: true, outdir: "dist", format: "esm", minify: true };
await Promise.all([
	build({
		...bundle,
		entryPoints: { browser: "src/browser/index.ts", "browser-search-worker": "src/browser/search-worker.ts" },
		platform: "browser",
		target: "es2022",
	}),
	build({
		...bundle,
		entryPoints: {
			node: "src/node/index.ts",
			"search-worker": "src/node/search-worker.ts",
			"bash-job-worker": "src/node/tools/bash/job-worker.ts",
		},
		platform: "node",
		target: "node24",
	}),
]);
