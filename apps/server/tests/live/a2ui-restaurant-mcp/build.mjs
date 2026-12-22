import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const source = (path) => new URL(path, import.meta.url);
const filenames = await readdir(source("photos/"));
const photos = Object.fromEntries(
	await Promise.all(
		filenames.map(async (name) => [
			`mock-photo:${name.replace(/\.jpeg$/, "")}`,
			`data:image/jpeg;base64,${(await readFile(source(`photos/${name}`))).toString("base64")}`,
		]),
	),
);

const outputDirectory = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(source("dist/"));
const bundle = await build({
	entryPoints: [fileURLToPath(source("panel.mjs"))],
	bundle: true,
	format: "iife",
	target: "es2022",
	minify: true,
	write: false,
	define: { RESTAURANT_PHOTOS: JSON.stringify(photos) },
});

const markup = await readFile(source("panel.html"), "utf8");
const packedScript = gzipSync(bundle.outputFiles[0].contents, { level: 9 }).toString("base64");
const bootstrap = `<script>
const packed = Uint8Array.from(atob("${packedScript}"), (byte) => byte.charCodeAt(0));
new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).text().then((source) => {
	const script = document.createElement("script");
	script.textContent = source;
	document.head.append(script);
}).catch(() => { document.querySelector("#restaurant-status").textContent = "找餐厅界面加载失败。"; });
</script>`;
const html = markup.replace("<!-- SCRIPT -->", () => bootstrap);
if (Buffer.byteLength(html) > 1024 * 1024) throw new Error("面板超过 Kit MCP App 的 1 MiB 资源上限");
await mkdir(outputDirectory, { recursive: true });
await Promise.all([
	writeFile(resolve(outputDirectory, "panel.html"), html),
	build({
		entryPoints: [fileURLToPath(source("http.mjs"))],
		bundle: true,
		platform: "node",
		target: "node22",
		format: "esm",
		minify: true,
		outfile: resolve(outputDirectory, "restaurant-mcp.mjs"),
		banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
	}),
]);
