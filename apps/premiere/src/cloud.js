import { ensure, id, origin, tools, videoBody, wait } from "./domain.js";

const server = "/api/v1/mcps/TextGenerateImage/mcp";
const maRoot = "/api/v1/agentstudio";
const hosts = /^https:\/\/[a-z0-9.-]+\.(aliyuncs\.com|aliyun\.com|alicdn\.com)\//i;
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function b64(data) {
	const u = new Uint8Array(data);
	let s = "";
	for (let i = 0; i < u.length; i += 3) {
		const n = (u[i] << 16) | (u[i + 1] << 8) | u[i + 2];
		s +=
			alphabet[n >>> 18] +
			alphabet[(n >>> 12) & 63] +
			(i + 1 < u.length ? alphabet[(n >>> 6) & 63] : "=") +
			(i + 2 < u.length ? alphabet[n & 63] : "=");
	}
	return s;
}
export function imageSource(file, bytes) {
	let ext = file.name.split(".").pop().toLowerCase();
	if (ext === "jpg") ext = "jpeg";
	return "data:image/" + ext + ";base64," + b64(bytes);
}
export function multipart(fields, name, data) {
	const boundary = "----HappyWan" + id();
	// All field values are provider-issued ASCII or local opaque identifiers.
	const ascii = (s) => Uint8Array.from(s.split(""), (c) => c.charCodeAt(0));
	const field = (k) => "--" + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"';
	const prefix = ascii(
		Object.entries(fields)
			.map(([k, v]) => field(k) + "\r\n\r\n" + v + "\r\n")
			.join("") +
			field("file") +
			'; filename="' +
			name +
			'"\r\nContent-Type: application/octet-stream\r\n\r\n',
	);
	const end = ascii("\r\n--" + boundary + "--\r\n");
	const out = new Uint8Array(prefix.length + data.byteLength + end.length);
	out.set(prefix);
	out.set(new Uint8Array(data), prefix.length);
	out.set(end, prefix.length + data.byteLength);
	return { body: out.buffer, headers: { "Content-Type": "multipart/form-data; boundary=" + boundary } };
}
async function checked(fetcher, url, options) {
	let r;
	try {
		r = await fetcher(url, { ...options, redirect: "error" });
	} catch {
		throw new Error("网络连接失败，请检查工作空间、网络及插件域名权限。");
	}
	if (!r.ok) {
		const data = await r.json().catch(() => ({}));
		const code = data?.error?.code || data?.code;
		const e = new Error(
			"百炼 HTTP " +
				r.status +
				(/^[a-zA-Z0-9_.-]{1,72}$/.test(code || "") ? " · " + code : "") +
				([401, 403].includes(r.status) ? "，请检查密钥及工作空间权限。" : ""),
		);
		e.http = r.status;
		throw e;
	}
	return r;
}
export function rpcBody(text, rid) {
	const packets = text.trim().startsWith("{")
		? [text]
		: text
				.split(/\r?\n/)
				.filter((s) => s.startsWith("data:"))
				.map((s) => s.slice(5).trim());
	for (const packet of packets) {
		if (!packet || packet === "[DONE]") continue;
		const obj = JSON.parse(packet);
		if (obj.id !== rid) continue;
		ensure(!obj.error && !obj.result?.isError, "图片工具未成功，请核查服务开通情况和素材链接。");
		return obj.result;
	}
	throw new Error("图片服务回执不完整。");
}
export function outputs(obj) {
	const urls = [];
	function visit(x) {
		if (Array.isArray(x)) x.forEach(visit);
		else if (x && typeof x === "object") Object.values(x).forEach(visit);
		else if (typeof x === "string") return links(x);
	}
	function links(x) {
		if (/^\s*[[{]/.test(x)) {
			try {
				visit(JSON.parse(x));
				return;
			} catch {}
		}
		const found = x.match(/https:\/\/[^<>\s"\\)\]]+/g) || [];
		for (const url of found) if (hosts.test(url) && !urls.includes(url)) urls.push(url);
	}
	visit(obj);
	return urls;
}
export function imageArguments(batch, prompt, urls, schema) {
	if (batch.mode === "gen") return { prompt, size: batch.params.size, n: 1 };
	if (batch.mode === "retouch") return { prompt, image_url: urls[0] };
	const props = schema?.properties || {};
	const key = Object.keys(props).find((k) => props[k].type === "array" && /image|url/i.test(k));
	if (key) return { prompt, [key]: urls };
	const names = Object.keys(props)
		.filter((k) => /image.*\d|url.*\d/i.test(k))
		.sort();
	ensure(names.length >= urls.length, "融合工具的参数格式不兼容，请检查 MCP 的输入定义。");
	return { prompt, ...Object.fromEntries(urls.map((url, i) => [names[i], url])) };
}
export class Cloud {
	constructor(config, fetcher = fetch) {
		this.base = origin(config.base);
		this.key = config.key;
		this.fetch = fetcher;
		ensure(this.key, "请先在设置中填写 API Key。");
	}
	async raw(path, options = {}) {
		ensure(path.startsWith("/api/v1/"), "非法请求路径。");
		return checked(this.fetch, this.base + path, {
			...options,
			headers: { ...options.headers, Authorization: "Bearer " + this.key },
		});
	}
	async api(path, data, headers = {}) {
		const r = await this.raw(path, {
			method: data ? "POST" : "GET",
			headers: { "Content-Type": "application/json", ...headers },
			...(data ? { body: JSON.stringify(data) } : {}),
		});
		return r.json();
	}
	ma(path, data) {
		return this.api(maRoot + path, data, data ? { "Idempotency-Key": "happywan-" + id() } : undefined);
	}
	async file(bytes, guard) {
		await guard();
		const r = await this.raw(maRoot + "/files", { method: "POST", ...multipart({}, "frame-" + id() + ".jpg", bytes) });
		let item = await r.json();
		for (let i = 0; i < 30 && item.status === "checking"; i++) {
			await wait(1200);
			await guard();
			item = await this.ma("/files/" + encodeURIComponent(item.id));
		}
		ensure(item.status === "available" && item.id, "参考帧尚未通过审核，请稍后重试或更换画面。");
		return item.id;
	}
	async upload(asset, bytes, guard) {
		const policy = await checked(
			this.fetch,
			"https://dashscope.aliyuncs.com/api/v1/uploads?action=getPolicy&model=happywan",
			{ headers: { Authorization: "Bearer " + this.key } },
		);
		const p = (await policy.json()).data;
		ensure(p && /^https:\/\/[a-z0-9.-]+\.aliyuncs\.com\/?$/i.test(p.upload_host), "临时上传地址异常。");
		const name = "asset-" + id() + "." + asset.name.split(".").pop().toLowerCase();
		const key = p.upload_dir + "/" + name;
		const form = multipart(
			{
				OSSAccessKeyId: p.oss_access_key_id,
				Signature: p.signature,
				policy: p.policy,
				"x-oss-object-acl": p.x_oss_object_acl,
				"x-oss-forbid-overwrite": p.x_oss_forbid_overwrite,
				key,
				success_action_status: "200",
			},
			name,
			bytes,
		);
		await guard();
		await checked(this.fetch, p.upload_host, { method: "POST", ...form });
		return "oss://" + key;
	}
	async submit(batch, prompt, urls) {
		const data = await this.api(
			"/api/v1/services/aigc/video-generation/video-synthesis",
			videoBody(batch, prompt, urls),
			{
				"X-DashScope-Async": "enable",
				...(urls.some((u) => u.startsWith("oss://")) ? { "X-DashScope-OssResourceResolve": "enable" } : {}),
			},
		);
		ensure(data.output?.task_id, "未取得任务 ID。");
		return data.output.task_id;
	}
	async status(task) {
		return (await this.api("/api/v1/tasks/" + encodeURIComponent(task))).output;
	}
	async download(url) {
		ensure(hosts.test(url), "仅能下载百炼返回的受信任素材。");
		const r = await checked(this.fetch, url, {});
		const bytes = await r.arrayBuffer();
		ensure(bytes.byteLength > 0, "下载为空，请检查结果链接是否过期。");
		return bytes;
	}
	async rpc(method, params, notify = false) {
		const rid = id();
		const r = await this.raw(server, {
			method: "POST",
			headers: {
				Accept: "application/json, text/event-stream",
				"Content-Type": "application/json",
				...(this.sid ? { "Mcp-Session-Id": this.sid } : {}),
				...(this.protocol ? { "MCP-Protocol-Version": this.protocol } : {}),
			},
			body: JSON.stringify({ jsonrpc: "2.0", ...(!notify ? { id: rid } : {}), method, params }),
		});
		this.sid = r.headers.get("mcp-session-id") || this.sid;
		if (!notify) return rpcBody(await r.text(), rid);
	}
	async listTools() {
		const info = await this.rpc("initialize", {
			protocolVersion: "2025-03-26",
			capabilities: {},
			clientInfo: { name: "happywan-premiere", version: "0.1.0" },
		});
		this.protocol = info.protocolVersion;
		await this.rpc("notifications/initialized", {}, true);
		this.catalog = (await this.rpc("tools/list", {})).tools;
		return this.catalog.map((t) => t.name).filter((k) => Object.values(tools).includes(k));
	}
	async image(batch, prompt, urls) {
		const name = tools[batch.mode];
		const spec = this.catalog?.find((x) => x.name === name);
		ensure(spec, "工作空间未开放 " + name + "，请在百炼开通或检查权限。");
		const data = await this.rpc("tools/call", {
			name,
			arguments: imageArguments(batch, prompt, urls, spec.inputSchema),
		});
		const results = outputs(data.structuredContent || data.content);
		ensure(results.length, "没有可下载的图片链接，请到百炼核查本次调用。");
		return results[0];
	}
}
