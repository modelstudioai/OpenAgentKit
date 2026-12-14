import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const source = fileURLToPath(new URL(".", import.meta.url));
const out = resolve(process.argv[2] ?? ".scratch/interactive-mcp/fc");
mkdirSync(out, { recursive: true });
await Promise.all([
	build({
		entryPoints: [resolve(source, "server.ts")],
		bundle: true,
		platform: "node",
		target: "node22",
		minify: true,
		format: "esm",
		outfile: resolve(out, "interactive-mcp.mjs"),
		banner: {
			js: 'import { createRequire as kitCreateRequire } from "node:module"; const require = kitCreateRequire(import.meta.url);',
		},
	}),
	...["vehicle", "training", "sales"].map(async (name) => {
		const script = await build({
			entryPoints: [resolve(source, `${name}.mjs`)],
			bundle: true,
			minify: true,
			write: false,
			format: "iife",
		});
		const html = readFileSync(resolve(source, `${name}.html`), "utf8");
		const css = readFileSync(resolve(source, "app.css"), "utf8");
		const javascript = script.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
		writeFileSync(
			resolve(out, `${name}.html`),
			html
				.replace("<!-- STYLE -->", () => `<style>${css}</style>`)
				.replace("<!-- SCRIPT -->", () => `<script>${javascript}</script>`),
		);
	}),
]);
