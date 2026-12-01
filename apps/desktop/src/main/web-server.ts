import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, isAbsolute, join, normalize, relative, sep } from "node:path";

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".map": "application/json; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
	".wasm": "application/wasm",
};

/** 只返回 root 内的文件。无扩展名的路径回落到 index.html，缺失的静态资源不回落。 */
export function resolveStaticFile(root: string, requestPath: string): string | null {
	let pathname: string;
	try {
		pathname = decodeURIComponent((requestPath.split("?")[0] ?? "/").replace(/\\/g, "/"));
	} catch {
		return null;
	}
	const candidate = normalize(join(root, pathname.replace(/^\/+/, "")));
	const fromRoot = relative(root, candidate);
	if (isAbsolute(fromRoot) || fromRoot.split(sep).includes("..")) return null;
	if (fromRoot === "" || fromRoot === ".") {
		const index = join(root, "index.html");
		return existsSync(index) ? index : null;
	}
	if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	if (extname(pathname)) return null;
	const index = join(root, "index.html");
	return existsSync(index) ? index : null;
}

export function startStaticServer(root: string): Promise<{ url: string; close: () => Promise<void> }> {
	const server = createServer((request, response) => {
		if (request.method !== "GET" && request.method !== "HEAD") {
			response.writeHead(405);
			response.end();
			return;
		}
		const file = resolveStaticFile(root, request.url ?? "/");
		if (!file) {
			response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
			response.end(request.method === "HEAD" ? undefined : "not found");
			return;
		}
		const type = TYPES[extname(file)] ?? "application/octet-stream";
		response.writeHead(200, { "content-type": type, "cache-control": "no-store" });
		if (request.method === "HEAD") {
			response.end();
			return;
		}
		createReadStream(file).pipe(response);
	});
	return new Promise((resolvePromise, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (!address || typeof address === "string") {
				reject(new Error("静态服务没有绑定到 127.0.0.1"));
				return;
			}
			resolvePromise({
				url: `http://127.0.0.1:${address.port}/`,
				close: () =>
					new Promise((done, closeReject) => {
						server.close((error) => (error ? closeReject(error) : done()));
					}),
			});
		});
	});
}
