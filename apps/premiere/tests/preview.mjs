import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { build } from "esbuild";

const script = await build({
	entryPoints: ["tests/bridge.js"],
	bundle: true,
	write: false,
	format: "iife",
	platform: "browser",
});
const base = "dist/HappyWan/";
createServer(async (req, res) => {
	res.setHeader("Cache-Control", "no-store");
	try {
		if (req.url === "/") {
			res.setHeader("Content-Type", "text/html; charset=utf-8");
			res.end(
				(await readFile(base + "panel.html", "utf8")).replace(
					'src="panel.js"',
					'src="test.js"></script><script src="panel.js"',
				),
			);
			return;
		}
		if (!["/test.js", "/panel.js", "/panel.css"].includes(req.url)) {
			res.writeHead(404).end();
			return;
		}
		res.setHeader("Content-Type", req.url.endsWith(".js") ? "text/javascript" : "text/css");
		res.end(req.url === "/test.js" ? script.outputFiles[0].contents : await readFile(base + req.url));
	} catch {
		res.writeHead(500).end();
	}
}).listen(47935, "127.0.0.1", () => process.stdout.write("http://127.0.0.1:47935\n"));
