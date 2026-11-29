import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createOpenAiAgentsApi } from "@openagentkit/collaboration-center";
import { startDemo } from "../server.mjs";
import { createTts, maxSpeechLength } from "./tts.mjs";

const modelTypes = {
	".json": "application/json",
	".moc3": "application/octet-stream",
	".png": "image/png",
};
const instructions = [
	"你是一个温柔的中文树洞助手，听用户说话，承认对方的感受，再给一个自然的开放式问题。",
	"发现用户表达情绪时，优先用工具描述中包含 play_live2d_motion 的 function 调用一次，选择符合对话的浏览器 Live2D 动作。",
	"等待动作回执后给出最终回复。工具偶尔不可用时，继续用文字回应。避免对用户的感受下诊断或做保证。",
	"回复控制在约 80 个中文字以内，用自然口语，尽量少用 Markdown、符号和列表，便于直接朗读。",
].join("\n");

function assetFor(path, assetDir) {
	if (path === "/live2d" || path === "/live2d/") {
		return [new URL("dist/index.html", import.meta.url), "text/html; charset=utf-8"];
	}
	if (path === "/live2d/core.js") {
		return [resolve(assetDir, "live2dcubismcore.min.js"), "text/javascript"];
	}
	if (/^\/live2d\/assets\/[a-z0-9_.-]+\.(css|js)$/i.test(path)) {
		return [new URL(`dist${path.slice(7)}`, import.meta.url), path.endsWith(".css") ? "text/css" : "text/javascript"];
	}
	const model = /^\/live2d\/model\/((?:[\w-][\w.-]*\/)*[\w.-]+)$/.exec(path)?.[1];
	const type = model && modelTypes[extname(model)];
	return type ? [resolve(assetDir, "Haru", model), type] : undefined;
}

async function speechText(request) {
	if (request.headers["content-type"]?.split(";")[0] !== "application/json") return undefined;
	const chunks = [];
	let length = 0;
	for await (const chunk of request.iterator({ destroyOnReturn: false })) {
		length += chunk.length;
		if (length > 12_000) {
			request.resume();
			return undefined;
		}
		chunks.push(chunk);
	}
	try {
		const { text } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		return typeof text === "string" && text.trim() && [...text.trim()].length <= maxSpeechLength
			? text.trim()
			: undefined;
	} catch {
		return undefined;
	}
}

async function replyAudio(request, response, synthesize) {
	const text = await speechText(request);
	if (!text) {
		response.writeHead(400).end();
		return;
	}
	const stop = new AbortController();
	const abort = () => stop.abort();
	response.once("close", abort);
	try {
		const audio = await synthesize(text, stop.signal);
		response.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": audio.byteLength }).end(audio);
	} catch {
		if (!stop.signal.aborted) response.writeHead(502).end();
	} finally {
		response.off("close", abort);
	}
}

export function startLive2dDemo({ databaseUrl, uiPort, centerPort, assetDir, agents, synthesize }) {
	return startDemo({
		databaseUrl,
		uiPort,
		centerPort,
		agents,
		groupName: "Live2D 树洞 Demo",
		async handleRequest(request, response, { path, uiUrl }) {
			if (path === "/live2d/tts") {
				if (request.method !== "POST" || request.headers.origin !== uiUrl) response.writeHead(403).end();
				else await replyAudio(request, response, synthesize);
				return true;
			}
			const asset = request.method === "GET" && assetFor(path, assetDir);
			if (!asset) return false;
			try {
				const bytes = await readFile(asset[0]);
				response.writeHead(200, { "Content-Type": asset[1], "X-Content-Type-Options": "nosniff" }).end(bytes);
			} catch (error) {
				if (error.code !== "ENOENT" && error.code !== "EISDIR") throw error;
				response.writeHead(404).end();
			}
			return true;
		},
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const baseUrl = process.env.COLLAB_AGENTS_BASE_URL;
	const apiKey = process.env.COLLAB_AGENTS_API_KEY;
	const assetDir = process.env.COLLAB_LIVE2D_ASSET_DIR;
	if (!baseUrl || !apiKey || !assetDir) {
		throw new Error("请配置 COLLAB_AGENTS_BASE_URL、COLLAB_AGENTS_API_KEY 和 COLLAB_LIVE2D_ASSET_DIR");
	}
	const demo = await startLive2dDemo({
		databaseUrl: process.env.COLLAB_DEMO_DATABASE_URL,
		uiPort: Number(process.env.COLLAB_LIVE2D_UI_PORT ?? 8794),
		centerPort: Number(process.env.COLLAB_LIVE2D_CENTER_PORT ?? 8795),
		assetDir,
		agents: createOpenAiAgentsApi({
			baseUrl,
			apiKey,
			model: process.env.COLLAB_AGENTS_MODEL ?? "qwen3.8-max",
			instructions,
		}),
		synthesize: createTts({
			baseUrl: process.env.COLLAB_LIVE2D_TTS_BASE_URL ?? baseUrl,
			apiKey: process.env.COLLAB_LIVE2D_TTS_API_KEY ?? apiKey,
			model: process.env.COLLAB_LIVE2D_TTS_MODEL ?? "qwen-audio-3.1-tts-flash",
			voice: process.env.COLLAB_LIVE2D_TTS_VOICE ?? "longanhuan_v3.1",
		}),
	});
	for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void demo.stop());
	process.stdout.write(`树洞 Demo ${demo.uiUrl}/live2d/ 配对码 ${await demo.makeCode(["chat", "tools"])}\n`);
}
