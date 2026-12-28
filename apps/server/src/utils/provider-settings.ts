import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BailianCredentials } from "../config.ts";

const STORE_NAME = "provider-settings.json";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const WORKSPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ProviderSettingsView {
	gateway: "sdk" | "mock";
	source: "override" | "env" | "none";
	baseUrl?: string;
	workspaceId?: string;
	hasApiKey: boolean;
	apiKeyMasked?: string;
	updatedAt?: string;
	updatedBy?: string;
}

export interface StoredProviderSettings {
	version: 1;
	baseUrl?: string;
	workspaceId?: string;
	apiKey: string;
	updatedAt: string;
	updatedBy?: string;
}

export function maskApiKey(apiKey: string): string {
	const trimmed = apiKey.trim();
	if (trimmed.length >= 16) return `${trimmed.slice(0, 6)}****${trimmed.slice(-4)}`;
	return "****";
}

export function normalizeProviderBaseUrl(value: string | null | undefined): string | undefined {
	if (value === undefined || value === null) return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	const parsed = URL.parse(trimmed);
	if (!parsed) throw new Error("Base URL 格式无效，请填写完整的 http(s) 地址");
	const loopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
	if (parsed.protocol !== "https:" && !(loopback && parsed.protocol === "http:")) {
		throw new Error("Base URL 必须使用 https://（仅本机回环地址允许 http://）");
	}
	if (parsed.username || parsed.password) throw new Error("Base URL 不能包含账号或密码");
	if (parsed.search || parsed.hash) throw new Error("Base URL 不能包含查询参数或片段");
	return trimmed.replace(/\/+$/, "");
}

export function normalizeProviderWorkspaceId(value: string | null | undefined): string | undefined {
	if (value === undefined || value === null) return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	if (!WORKSPACE_ID_RE.test(trimmed)) {
		throw new Error("Workspace ID 格式无效，仅支持字母、数字、点、下划线和连字符");
	}
	return trimmed;
}

export function normalizeProviderApiKey(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	if (trimmed.length > 512 || /[\s\p{Cc}]/u.test(trimmed)) {
		throw new Error("API Key 格式无效，不能包含空白或控制字符");
	}
	return trimmed;
}

function storePath(dataDir: string): string {
	return join(dataDir, STORE_NAME);
}

export function readStoredProviderSettings(dataDir: string): StoredProviderSettings | undefined {
	try {
		const raw = JSON.parse(readFileSync(storePath(dataDir), "utf8")) as Partial<StoredProviderSettings>;
		if (!raw || typeof raw !== "object" || raw.version !== 1) return undefined;
		const apiKey = typeof raw.apiKey === "string" ? normalizeProviderApiKey(raw.apiKey) : undefined;
		const baseUrl = typeof raw.baseUrl === "string" ? normalizeProviderBaseUrl(raw.baseUrl) : undefined;
		const workspaceId = typeof raw.workspaceId === "string" ? normalizeProviderWorkspaceId(raw.workspaceId) : undefined;
		if (!apiKey || (!baseUrl && !workspaceId) || (baseUrl && workspaceId)) return undefined;
		return {
			version: 1,
			...(baseUrl ? { baseUrl } : {}),
			...(workspaceId ? { workspaceId } : {}),
			apiKey,
			updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
			...(typeof raw.updatedBy === "string" && raw.updatedBy ? { updatedBy: raw.updatedBy } : {}),
		};
	} catch {
		return undefined;
	}
}

export function writeStoredProviderSettings(dataDir: string, stored: StoredProviderSettings): void {
	const file = storePath(dataDir);
	const dir = dirname(file);
	mkdirSync(dir, { recursive: true });
	const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	try {
		writeFileSync(tmp, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
		try {
			chmodSync(tmp, 0o600);
		} catch {
			/* 非 POSIX 文件系统忽略 chmod 失败 */
		}
		renameSync(tmp, file);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
}

export function deleteStoredProviderSettings(dataDir: string): void {
	try {
		rmSync(storePath(dataDir), { force: true });
	} catch {
		/* 文件不存在时忽略 */
	}
}

export function storedToCredentials(stored: StoredProviderSettings): BailianCredentials {
	return {
		apiKey: stored.apiKey,
		...(stored.baseUrl ? { baseUrl: stored.baseUrl } : {}),
		...(stored.workspaceId ? { workspaceId: stored.workspaceId } : {}),
	};
}

export function buildProviderSettingsView(input: {
	mode: "sdk" | "mock";
	source: "override" | "env" | "none";
	credentials?: BailianCredentials;
	updatedAt?: string;
	updatedBy?: string;
}): ProviderSettingsView {
	const creds = input.credentials;
	return {
		gateway: input.mode,
		source: input.source,
		...(creds?.baseUrl ? { baseUrl: creds.baseUrl } : {}),
		...(creds?.workspaceId ? { workspaceId: creds.workspaceId } : {}),
		hasApiKey: Boolean(creds?.apiKey),
		...(creds?.apiKey ? { apiKeyMasked: maskApiKey(creds.apiKey) } : {}),
		...(input.updatedAt ? { updatedAt: input.updatedAt } : {}),
		...(input.updatedBy ? { updatedBy: input.updatedBy } : {}),
	};
}
