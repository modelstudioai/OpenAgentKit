import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const source = fileURLToPath(new URL(".", import.meta.url));
const out = resolve(process.argv[2] ?? ".scratch/todo-mcp/fc");
mkdirSync(out, { recursive: true });
const [app] = await Promise.all([
	build({ entryPoints: [resolve(source, "app.mjs")], bundle: true, minify: true, write: false, format: "iife" }),
	build({
		entryPoints: [resolve(source, "server.ts")],
		bundle: true,
		platform: "node",
		target: "node22",
		format: "esm",
		outfile: resolve(out, "todo-mcp.mjs"),
		banner: {
			js: 'import { createRequire as kitCreateRequire } from "node:module"; const require = kitCreateRequire(import.meta.url);',
		},
	}),
]);
const template = readFileSync(resolve(source, "app.html"), "utf8");
const script = app.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
writeFileSync(
	resolve(out, "todo-app.html"),
	template.replace("<!-- TODO_APP_SCRIPT -->", () => `<script>${script}</script>`),
);
