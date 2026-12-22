import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { unzipSync, zipSync } from "fflate";
import { origin } from "./src/domain.js";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const destination = "dist/HappyWan";
await mkdir(destination, { recursive: true });
const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
for (const f of ["manifest.json", "index.html", "panel.html"]) await copyFile(f, destination + "/" + f);
if (process.env.HAPPYWAN_WORKSPACE) {
	const path = destination + "/index.html";
	const html = await readFile(path, "utf8");
	const preset = origin(process.env.HAPPYWAN_WORKSPACE);
	const configured = html.replace(/(id="domain"[^>]*value=")"/, "$1" + preset + '"');
	if (!configured.includes(preset)) throw new Error("工作空间预填失败");
	await writeFile(path, configured);
}
const common = {
	bundle: true,
	platform: "browser",
	minify: true,
	legalComments: "none",
	target: "es2020",
	define: { "process.env.NODE_ENV": '"production"' },
};
await build({
	...common,
	entryPoints: ["src/host.js"],
	external: ["premierepro", "uxp"],
	format: "cjs",
	outfile: destination + "/host.js",
});
await build({
	...common,
	entryPoints: ["src/panel.jsx"],
	jsx: "automatic",
	format: "iife",
	outfile: destination + "/panel.js",
});
const files = ["manifest.json", "index.html", "panel.html", "host.js", "panel.css", "panel.js"];
for (const f of files) {
	const data = await readFile(destination + "/" + f, "utf8");
	if (!data.length || /sk-[0-9a-zA-Z]{20,}/.test(data)) throw new Error("产物检查失败 " + f);
}
const ccx = "HappyWan-" + manifest.version + ".ccx";
const entries = Object.fromEntries(
	await Promise.all(files.map(async (f) => [f, await readFile(destination + "/" + f)])),
);
const pack = zipSync(entries);
await writeFile("dist/" + ccx, pack);
const decoded = unzipSync(await readFile("dist/" + ccx));
for (const f of files) if (!entries[f].equals(decoded[f])) throw new Error("解包校验失败");
await writeFile("dist/README.txt", await readFile("README.md"));
process.stdout.write("已打包 dist/" + ccx + "\n");
