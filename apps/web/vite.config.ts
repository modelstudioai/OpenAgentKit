import { readFile, realpath } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { env } from "node:process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defaultAllowedOrigins, defineConfig, type Plugin, send } from "vite";
import { resolveServerDevOrigin, resolveWebDevPort } from "../../scripts/dev-web-port.ts";

const corsOrigins = env.KIT_WEB_DEV_CORS_ORIGIN?.split(",")
	.map((origin) => origin.trim())
	.filter(Boolean);
const cors = corsOrigins?.length ? { origin: [defaultAllowedOrigins, ...corsOrigins] } : undefined;

const distContentTypes: Record<string, string> = {
	".js": "text/javascript",
	".mjs": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".map": "application/json",
	".html": "text/html",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
};

// Vite 不监听构建目录。代理调试时直接返回磁盘上的产物，避免复用上次转译的模块。
function serveDistRaw(): Plugin {
	return {
		name: "kit-serve-dist-raw",
		apply: "serve",
		configureServer(server) {
			const distRoot = resolve(server.config.root, server.config.build.outDir) + sep;
			server.middlewares.use(async (req, res, next) => {
				const pathname = req.url?.split("?")[0];
				if (!pathname?.startsWith("/dist/")) return next();
				if (req.method !== "GET" && req.method !== "HEAD") {
					res.writeHead(405, { Allow: "GET, HEAD" }).end();
					return;
				}
				try {
					const file = await realpath(resolve(distRoot, decodeURIComponent(pathname.slice("/dist/".length))));
					if (!file.startsWith(distRoot)) {
						res.writeHead(403).end();
						return;
					}
					const type = distContentTypes[extname(file)] ?? "application/octet-stream";
					const bytes = await readFile(file);
					send(req, res, bytes, type, { cacheControl: "no-store", headers: { "Content-Length": bytes.length } });
				} catch {
					// watch 重建期间文件可能暂时不存在，不能回退到 SPA 的 index.html。
					res.writeHead(404).end();
				}
			});
		},
	};
}

export default defineConfig({
	plugins: [react(), tailwindcss(), ...(env.KIT_WEB_PROXY_DEBUG === "1" ? [serveDistRaw()] : [])],
	server: {
		port: resolveWebDevPort(env.KIT_WEB_DEV_PORT),
		strictPort: true,
		proxy: { "/api": resolveServerDevOrigin(env.PORT) },
		cors,
	},
	preview: { cors },
	build: {
		outDir: "dist",
		sourcemap: true,
		rollupOptions:
			env.KIT_WEB_NO_HASH === "1"
				? {
						output: {
							entryFileNames: "assets/[name].js",
							chunkFileNames: "assets/[name].js",
							assetFileNames: "assets/[name][extname]",
						},
					}
				: undefined,
	},
});
