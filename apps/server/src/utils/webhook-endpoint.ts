import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BailianCredentials } from "../config.ts";
import { redactSecrets } from "../config.ts";
import { workspaceBaseUrl } from "../gateway/bailian/bailian-rest.ts";

const CALLBACK_PATH = "/api/kit/webhooks/bailian";
const STORE_NAME = "webhook-endpoint.json";
const EVENTS = [
	"session.status_idled",
	"session.status_terminated",
	"session.thread_idled",
	"session.thread_terminated",
];

export interface WebhookSettingsView {
	publicUrl?: string;
	callbackUrl?: string;
	status: "unconfigured" | "active" | "error";
	/** 最近一次连通探测。与登记状态分开。 */
	probeStatus?: "ok" | "failed" | "untested";
	detail?: string;
	checkedAt?: string;
}

interface StoredWebhook {
	publicUrl: string;
	url: string;
	id: string;
	signingSecret: string;
	/** 端点登记是否成功。连通性测试失败不改写此字段。 */
	status: "active" | "error";
	/** 规范化后的百炼服务地址，用于识别工作空间。 */
	serviceUrl: string;
	probeStatus?: "ok" | "failed";
	detail?: string;
	checkedAt?: string;
}

export interface EnsureWebhookOptions {
	dataDir: string;
	publicUrl: string;
	credentials: BailianCredentials;
	fetchImpl?: typeof fetch;
	/** 仅管理操作显式轮换时为真。启动登记不得自动 reset_secret。 */
	resetSecret?: boolean;
}

/** 把用户给的对外入口补成百炼要投递的完整回调。 */
export function webhookCallbackUrl(publicUrl: string): string {
	const base = publicUrl.trim().replace(/\/+$/, "");
	return base.endsWith(CALLBACK_PATH) ? base : `${base}${CALLBACK_PATH}`;
}

/** 百炼拒绝私网、回环、链路本地和保留地址。这里先挡掉，避免创建后立刻被禁用。 */
export function assertPublicWebhookUrl(publicUrl: string): string {
	const normalized = publicUrl.trim().replace(/\/+$/, "");
	let url: URL;
	try {
		url = new URL(normalized);
	} catch {
		throw new Error("请填写 http 或 https 地址");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("请填写 http 或 https 地址");
	}
	if (isPrivateHost(url.hostname)) {
		throw new Error("请填写部署这台服务的公网 IP 加端口，或映射到该服务的域名。私网和本机地址不能使用");
	}
	return normalized;
}

/** 管理端读取已保存的对外入口。不返回签名密钥。 */
export function readWebhookSettings(dataDir: string, callbackUrl = "", serviceUrl = ""): WebhookSettingsView {
	const entries = readEntries(join(dataDir, STORE_NAME));
	const stored =
		(callbackUrl && serviceUrl ? findEntry(entries, callbackUrl, serviceUrl) : undefined) ??
		(callbackUrl ? findEntry(entries, callbackUrl, serviceUrl) ?? findLegacy(entries, callbackUrl) : undefined) ??
		latestEntry(entries);
	if (!stored) return { status: "unconfigured" };
	return toView(stored);
}

/**
 * 同一工作空间、同一回调地址复用已保存的密钥。
 * 地址或工作空间变了时向百炼新建端点。遇 409 时核对归属；密钥轮换仅在 resetSecret 时触发。
 */
export async function ensureWebhookSigningSecret(options: EnsureWebhookOptions): Promise<string> {
	const publicUrl = assertPublicWebhookUrl(options.publicUrl);
	const callback = webhookCallbackUrl(publicUrl);
	const serviceUrl = workspaceBaseUrl(options.credentials);
	const file = join(options.dataDir, STORE_NAME);
	const entries = readEntries(file);
	const fetchImpl = options.fetchImpl ?? fetch;
	const exact = findEntry(entries, callback, serviceUrl);
	if (exact && canReuse(exact, callback, serviceUrl)) {
		if (exact.publicUrl !== publicUrl) writeEntry(file, { ...exact, publicUrl });
		return exact.signingSecret;
	}
	const legacy = findLegacy(entries, callback);
	if (legacy) {
		const existing = await findEndpointByUrl(options.credentials, callback, fetchImpl);
		if (existing && existing.id === legacy.id) {
			const migrated: StoredWebhook = {
				...legacy,
				publicUrl,
				serviceUrl,
				status: "active",
			};
			writeEntry(file, migrated);
			return migrated.signingSecret;
		}
	}
	let endpoint: { id: string; signingSecret: string };
	try {
		endpoint = await createEndpoint(options.credentials, callback, fetchImpl);
	} catch (error) {
		if (!isDuplicateWebhookUrl(error)) throw error;
		const existing = await findEndpointByUrl(options.credentials, callback, fetchImpl);
		if (!existing) throw error;
		const reusable = findEntry(entries, callback, serviceUrl);
		if (reusable && canReuse(reusable, callback, serviceUrl)) {
			writeEntry(file, {
				...reusable,
				publicUrl,
				url: callback,
				id: existing.id,
				serviceUrl,
				status: "active",
			});
			return reusable.signingSecret;
		}
		if (!options.resetSecret) {
			throw new Error(
				"云上已有相同回调地址的端点，但本地没有可用的签名密钥。请配置 KIT_WEBHOOK_SIGNING_SECRET，或删除云上端点后重试",
			);
		}
		endpoint = await resetEndpointSecret(options.credentials, existing.id, fetchImpl);
	}
	writeEntry(file, {
		publicUrl,
		url: callback,
		id: endpoint.id,
		signingSecret: endpoint.signingSecret,
		serviceUrl,
		status: "active",
	});
	for (const previous of entries) {
		if (previous.serviceUrl !== serviceUrl || previous.id === endpoint.id) continue;
		await deleteEndpoint(options.credentials, previous.id, fetchImpl).catch(() => undefined);
		if (previous.url !== callback) removeEntry(file, previous);
	}
	return endpoint.signingSecret;
}

/** 让百炼向已登记的地址发一次测试。失败只记探测结果，不把登记标成 error，也不轮换密钥。 */
export async function probeWebhookEndpoint(options: EnsureWebhookOptions): Promise<WebhookSettingsView> {
	const file = join(options.dataDir, STORE_NAME);
	const callback = webhookCallbackUrl(assertPublicWebhookUrl(options.publicUrl));
	const serviceUrl = workspaceBaseUrl(options.credentials);
	const entries = readEntries(file);
	const stored = findEntry(entries, callback, serviceUrl) ?? findLegacy(entries, callback);
	if (!stored || (stored.serviceUrl && stored.serviceUrl !== serviceUrl)) {
		throw new Error("尚未登记回调地址");
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	let detail = "百炼已连通";
	let probeFailed = false;
	try {
		const response = await fetchImpl(`${workspaceBaseUrl(options.credentials)}/webhook_endpoints/${stored.id}/test`, {
			method: "POST",
			headers: { authorization: `Bearer ${options.credentials.apiKey}` },
		});
		const text = await response.text();
		if (!response.ok) {
			probeFailed = true;
			detail = failureDetail(response.status, text);
		}
	} catch (error) {
		probeFailed = true;
		detail = redactSecrets(error instanceof Error ? error.message : "连通失败").slice(0, 300);
	}
	const next: StoredWebhook = {
		...stored,
		serviceUrl: stored.serviceUrl || serviceUrl,
		probeStatus: probeFailed ? "failed" : "ok",
		detail,
		checkedAt: new Date().toISOString(),
	};
	writeEntry(file, next);
	return toView(next);
}

function canReuse(stored: StoredWebhook, callback: string, serviceUrl: string) {
	if (stored.url !== callback || !stored.signingSecret.startsWith("whsec_")) return false;
	if (!stored.serviceUrl) return false;
	return stored.serviceUrl === serviceUrl;
}

function toView(stored: StoredWebhook): WebhookSettingsView {
	return {
		publicUrl: stored.publicUrl,
		callbackUrl: stored.url,
		status: stored.status,
		probeStatus: stored.probeStatus ?? "untested",
		...(stored.detail ? { detail: stored.detail } : {}),
		...(stored.checkedAt ? { checkedAt: stored.checkedAt } : {}),
	};
}

function entryKey(entry: Pick<StoredWebhook, "serviceUrl" | "url">) {
	return `${entry.serviceUrl}\0${entry.url}`;
}

function findEntry(entries: StoredWebhook[], callback: string, serviceUrl: string) {
	if (!serviceUrl && !callback) return undefined;
	if (serviceUrl && callback) {
		return entries.find((entry) => entry.url === callback && entry.serviceUrl === serviceUrl);
	}
	if (serviceUrl) return entries.find((entry) => entry.serviceUrl === serviceUrl);
	return entries.find((entry) => entry.url === callback);
}

function findLegacy(entries: StoredWebhook[], callback: string) {
	return entries.find((entry) => entry.url === callback && !entry.serviceUrl);
}

function latestEntry(entries: StoredWebhook[]) {
	return entries.at(-1);
}

function readEntries(file: string): StoredWebhook[] {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as
			| Partial<StoredWebhook>
			| { version?: number; entries?: Partial<StoredWebhook>[] };
		if (parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)) {
			return ((parsed as { entries: Partial<StoredWebhook>[] }).entries)
				.map(normalizeEntry)
				.filter((entry): entry is StoredWebhook => Boolean(entry));
		}
		const single = normalizeEntry(parsed as Partial<StoredWebhook>);
		return single ? [single] : [];
	} catch {
		return [];
	}
}

function normalizeEntry(parsed: Partial<StoredWebhook>): StoredWebhook | undefined {
	if (!parsed.url || !parsed.id || !parsed.signingSecret?.startsWith("whsec_")) return undefined;
	return {
		publicUrl: parsed.publicUrl || publicUrlFromCallback(parsed.url),
		url: parsed.url,
		id: parsed.id,
		signingSecret: parsed.signingSecret,
		serviceUrl: typeof parsed.serviceUrl === "string" ? parsed.serviceUrl : "",
		status: parsed.status === "error" ? "error" : "active",
		...(parsed.probeStatus === "ok" || parsed.probeStatus === "failed" ? { probeStatus: parsed.probeStatus } : {}),
		...(parsed.detail ? { detail: parsed.detail } : {}),
		...(parsed.checkedAt ? { checkedAt: parsed.checkedAt } : {}),
	};
}

function writeEntry(file: string, stored: StoredWebhook): void {
	const entries = readEntries(file).filter((entry) => {
		if (entryKey(entry) === entryKey(stored)) return false;
		// 写入带归属的记录时去掉同回调的无归属旧行，避免误复用。
		if (stored.serviceUrl && !entry.serviceUrl && entry.url === stored.url) return false;
		return true;
	});
	entries.push(stored);
	writeEntries(file, entries);
}

function removeEntry(file: string, target: StoredWebhook): void {
	writeEntries(
		file,
		readEntries(file).filter((entry) => entryKey(entry) !== entryKey(target)),
	);
}

function writeEntries(file: string, entries: StoredWebhook[]): void {
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
}

function publicUrlFromCallback(callback: string): string {
	return callback.endsWith(CALLBACK_PATH) ? callback.slice(0, -CALLBACK_PATH.length) : callback;
}

async function createEndpoint(credentials: BailianCredentials, callback: string, fetchImpl: typeof fetch) {
	const response = await fetchImpl(`${workspaceBaseUrl(credentials)}/webhook_endpoints`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${credentials.apiKey}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({
			description: "Kit 终态消息副本",
			url: callback,
			events: EVENTS,
		}),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`创建 Webhook 失败：HTTP ${response.status} ${redactSecrets(text.slice(0, 300))}`);
	}
	return parseSecretResponse(text, "创建 Webhook");
}

async function findEndpointByUrl(credentials: BailianCredentials, callback: string, fetchImpl: typeof fetch) {
	const response = await fetchImpl(`${workspaceBaseUrl(credentials)}/webhook_endpoints`, {
		method: "GET",
		headers: { authorization: `Bearer ${credentials.apiKey}` },
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`列出 Webhook 失败：HTTP ${response.status} ${redactSecrets(text.slice(0, 300))}`);
	}
	let body: { data?: unknown };
	try {
		body = JSON.parse(text) as { data?: unknown };
	} catch {
		throw new Error("列出 Webhook 的响应无法解析");
	}
	const rows = Array.isArray(body.data) ? body.data : [];
	for (const row of rows) {
		if (!row || typeof row !== "object") continue;
		const item = row as { id?: unknown; url?: unknown };
		if (typeof item.url === "string" && item.url === callback && typeof item.id === "string" && item.id) {
			return { id: item.id };
		}
	}
	return undefined;
}

async function resetEndpointSecret(credentials: BailianCredentials, id: string, fetchImpl: typeof fetch) {
	const response = await fetchImpl(`${workspaceBaseUrl(credentials)}/webhook_endpoints/${id}/reset_secret`, {
		method: "POST",
		headers: { authorization: `Bearer ${credentials.apiKey}` },
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(`重置 Webhook 签名失败：HTTP ${response.status} ${redactSecrets(text.slice(0, 300))}`);
	}
	const parsed = parseSecretResponse(text, "重置 Webhook 签名");
	return { id: parsed.id || id, signingSecret: parsed.signingSecret };
}

function parseSecretResponse(text: string, action: string) {
	let body: { id?: unknown; signing_secret?: unknown };
	try {
		body = JSON.parse(text) as { id?: unknown; signing_secret?: unknown };
	} catch {
		throw new Error(`${action}的响应无法解析`);
	}
	const id = typeof body.id === "string" ? body.id : "";
	const signingSecret = typeof body.signing_secret === "string" ? body.signing_secret : "";
	if (!signingSecret.startsWith("whsec_")) throw new Error(`${action}的响应缺少签名密钥`);
	return { id, signingSecret };
}

function isDuplicateWebhookUrl(error: unknown) {
	const message = error instanceof Error ? error.message : String(error);
	return message.includes("HTTP 409") && /same url already exists|already exists/i.test(message);
}

async function deleteEndpoint(credentials: BailianCredentials, id: string, fetchImpl: typeof fetch) {
	await fetchImpl(`${workspaceBaseUrl(credentials)}/webhook_endpoints/${id}`, {
		method: "DELETE",
		headers: { authorization: `Bearer ${credentials.apiKey}` },
	});
}

function failureDetail(status: number, text: string): string {
	try {
		const body = JSON.parse(text) as { error?: { message?: unknown } };
		if (typeof body.error?.message === "string" && body.error.message) {
			return redactSecrets(body.error.message).slice(0, 300);
		}
	} catch {
		/* 用状态码说明。 */
	}
	return `连通失败：HTTP ${status}`;
}

function isPrivateHost(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
	if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true;
	const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
	if (!match) return false;
	const a = Number(match[1]);
	const b = Number(match[2]);
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	return a === 192 && b === 168;
}
