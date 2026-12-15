import { realpath, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import type { HttpRequest } from "./request.ts";

type FileResponse = ServerResponse & { sendFile(path: string, options: { root: string }): void };

// 不把站点目录变成通用文件服务器。只公开 Vite 输出和 public/brand。
const asset = /^\/(?:assets|brand)\/.+\.(?:css|m?js|png|jpe?g|svg|ico|webp|gif|avif|woff2?|ttf|wasm|json)$/i;
const reserved = /^\/(?:api|healthz|openapi\.json|docs|assets|brand)(?:\/|$)/i;

async function publicFile(root: string, path: string) {
	const file = await realpath(join(root, path));
	const local = relative(root, file);
	if (isAbsolute(local) || local.split(sep).some((part) => part.startsWith("."))) return;
	if ((await stat(file)).isFile()) return file;
}

function sitePath(req: HttpRequest) {
	if (req.method !== "GET" && req.method !== "HEAD") return;
	let path: string;
	try {
		path = decodeURIComponent(req.path);
	} catch {
		return;
	}
	if (
		path.includes("\\") ||
		path.includes("\0") ||
		path.includes("//") ||
		path.split("/").some((s) => s.startsWith("."))
	)
		return;
	if (asset.test(path)) return path;
	if (reserved.test(path)) return;
	if (path === "/" || path === "/index.html") return "index.html";
	// Fetch、缺失的文件和未找到的 API 不参与 CSR 导航回退。
	if (extname(path) || (req.headers["sec-fetch-mode"] && req.headers["sec-fetch-mode"] !== "navigate")) return;
	if (req.headers.accept?.split(",").some((item) => item.split(";")[0]?.trim() === "text/html")) return "index.html";
}

export async function createWebSite(directory: string) {
	const root = await realpath(directory);
	if (!(await publicFile(root, "index.html").catch(() => undefined))) {
		throw new Error("KIT_WEB_ROOT 必须指向含 index.html 的员工站点目录");
	}
	return async (req: HttpRequest, res: FileResponse, next: () => void) => {
		const path = sitePath(req);
		if (!path) return next();
		const file = await publicFile(root, path).catch(() => undefined);
		if (!file) return next();
		res.setHeader("X-Content-Type-Options", "nosniff");
		if (path === "index.html") {
			res.setHeader("Cache-Control", "no-store");
			res.setHeader("Referrer-Policy", "no-referrer");
			res.setHeader("X-Frame-Options", "SAMEORIGIN");
		} else {
			res.setHeader("Cache-Control", path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
		}
		// 用已验证的站点根目录作为边界，部署目录本身可以位于隐藏的父目录下。
		res.sendFile(relative(root, file), { root });
	};
}
