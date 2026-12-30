import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { UPLOAD_MAX_BYTES } from "@openagentkit/sdk/protocol";

export interface BailianCredentials {
	apiKey: string;
	baseUrl?: string;
	workspaceId?: string;
}

interface DatabaseAddress {
	host: string;
	port: number;
	user: string;
	password: string;
	name: string;
	ssl: boolean;
}

export type DatabaseConfig =
	| { driver: "sqlite" }
	| ({ driver: "mysql" } & DatabaseAddress)
	| ({ driver: "postgres" } & DatabaseAddress);

import type { OidcClient, OidcConfig, OidcGroups, RegisteredLogins } from "./login-types.ts";

export interface MongoConfig {
	url: string;
}

export interface SessionReconcileConfig {
	enabled: boolean;
	timeZone: string;
	startAt: string;
	restAt: string;
	until: string;
	concurrency: number;
	startHour: number;
	startMinute: number;
}

export type { OidcConfig } from "./login-types.ts";
export interface ServerConfig {
	port: number;
	dataDir: string;
	/** 显式设置队列目录才启用独立设备通道，不继承员工页面的本机授权。 */
	deviceWorker?: {
		directory: string;
		ttlMs?: number;
	};
	database: DatabaseConfig;
	agentAccessMode?: "prepare" | "enforced";
	readonly authMode: "member" | "oidc";
	readonly passwordLogin: boolean;
	readonly memberRegistration: boolean;
	readonly adminPasswordLogin: boolean;
	oidc?: OidcConfig;
	loginSources?: RegisteredLogins;
	corsOrigins: string[];
	sessionCookie: { sameSite: "Lax" | "None"; name?: string };
	gatewayMode: "auto" | "mock" | "sdk";
	/** 解析后的实际 gateway 模式（auto 时按凭据有无决定） */
	resolvedGateway: "mock" | "sdk";
	bailian?: BailianCredentials;
	confirmSecret: string;
	pingIntervalMs: number;
	pingTimeoutMs: number;
	/** 对外公开 base url；空串表示「与访问者同源」（反代/壳注入场景） */
	publicBaseUrl: string;
	/** 终态消息入队方式。`stream` 看本地实时流，`webhook` 看公网回调，二者互斥。 */
	sessionMessageSyncMode: "stream" | "webhook";
	/** 百炼回调公网地址。只在 webhook 模式认 `KIT_WEBHOOK_PUBLIC_URL`，管理端不能改写。 */
	webhookPublicUrl?: string;
	/** 终态消息副本的签名密钥。环境变量只作测试覆盖；正式值保存在数据目录。不写入日志。 */
	webhookSigningSecret?: string;
	/** 仅 webhook 模式，并且公网地址与签名密钥都在时为真。 */
	sessionMessageSync: boolean;
	/** 消息正文所在的 MongoDB。缺省本机 `mongodb://127.0.0.1:27017/kit`；设为 `off` 时不回写，员工历史直接读云端。 */
	mongodb?: MongoConfig;
	/** 会话消息正文补同步定时任务。开关默认打开；未配置 MongoDB 时不启动。 */
	sessionReconcile: SessionReconcileConfig;
	/** 可选的只读员工 Web 构建目录，独立部署 API 时不启用。 */
	webRoot?: string;
	/** 单文件上传上限（字节）。超限直接 400，避免把大文件读进内存。 */
	uploadMaxBytes: number;
	/** 普通 JSON 请求体上限（字节）；上传路由单独用 uploadMaxBytes。 */
	bodyLimitBytes: number;
	/** 每 subject 的令牌桶速率（请求/秒）与突发容量；0 表示关闭限流。 */
	rateLimitRps: number;
	rateLimitBurst: number;
	/** 建会话时等待附件扫描可用的最长时间（毫秒）；超时返回可重试的 409。 */
	fileScanTimeoutMs: number;
	/** **仅 mock gateway**：模拟 provider 的文件扫描耗时，用来离线测「未就绪 → 409 可重试」。 */
	mockFileScanDelayMs: number;
	/** 只允许带有独立服务 ID 的机器凭据。 */
	adminPrincipals: AdminPrincipal[];
	/** 默认月度 Credits（`KIT_QUOTA_DEFAULT_MONTHLY`）；仅在政策行未被人工改过时生效。 */
	quotaDefaultMonthly?: number;
	/** 评测 workspace 根目录列表（`KIT_EVAL_WORKSPACES` 逗号分隔）：控制面只读浏览用。 */
	evalWorkspaces: string[];
}

export interface AdminPrincipal {
	token: string;
	machineId: string;
	role: "admin";
}

/** 清理批次拒绝遗留环境，防止默默丢失旧脚本访问或继续以人员令牌启动。 */
export function parseAdminPrincipals(env: NodeJS.ProcessEnv): AdminPrincipal[] {
	if (env.ADMIN_TOKEN?.trim() || env.KIT_ADMIN_TOKENS?.trim())
		throw new Error("静态管理员令牌已停用，请迁移至 KIT_MACHINE_TOKENS 或管理员 Cookie");
	const out: AdminPrincipal[] = [];
	addMachines(env.KIT_MACHINE_TOKENS, new Set(), out);
	return out;
}
function addMachines(entries: string | undefined, seen: Set<string>, out: AdminPrincipal[]) {
	// 同一机器 ID 可短期并存新旧密钥。禁止与其他机器共享密钥。
	for (const entry of (entries ?? "").split(",")) {
		if (!entry.trim()) continue;
		const match = /^([a-z][a-z0-9._-]{1,62}):([A-Za-z0-9_-]{32,256})$/.exec(entry.trim());
		if (!match?.[1] || !match[2] || seen.has(match[2]))
			throw new Error("KIT_MACHINE_TOKENS 需要独立的机器 ID 及不重复的高强度密钥");
		seen.add(match[2]);
		out.push({ machineId: match[1], token: match[2], role: "admin" });
	}
}

function parseGatewayMode(env: NodeJS.ProcessEnv): ServerConfig["gatewayMode"] {
	const mode = (env.KIT_GATEWAY?.trim() || "auto") as ServerConfig["gatewayMode"];
	if (mode !== "auto" && mode !== "mock" && mode !== "sdk") {
		throw new Error(`KIT_GATEWAY 只能是 auto|mock|sdk，收到：${mode}`);
	}
	return mode;
}

const KEYCLOAK_REALM_PATH = /\/realms\/([A-Za-z0-9._-]+)$/;

function isKeycloakBrowserUrl(url: URL): boolean {
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	return (url.protocol === "https:" || (local && url.protocol === "http:")) && !url.username && !url.password;
}

function parseKeycloakUsersUrl(issuer: string, override?: string): string {
	const value = override?.trim();
	if (!value) return issuer.replace(KEYCLOAK_REALM_PATH, "/admin/master/console/#/$1/users");
	const url = URL.parse(value);
	if (!url || !isKeycloakBrowserUrl(url) || url.search) {
		throw new Error("KIT_KEYCLOAK_USERS_URL 必须是无凭据和查询参数的 HTTPS URL；本地回环地址支持 HTTP");
	}
	return url.href;
}

function parseKeycloakAdminApiUrl(issuer: string, override?: string): string {
	const value = override?.trim();
	if (!value) return issuer.replace(KEYCLOAK_REALM_PATH, "/admin/realms/$1");
	const url = URL.parse(value.replace(/\/$/, ""));
	const realm = issuer.slice(issuer.lastIndexOf("/") + 1);
	if (
		!url ||
		!isKeycloakBrowserUrl(url) ||
		url.search ||
		url.hash ||
		!url.pathname.endsWith(`/admin/realms/${realm}`)
	) {
		throw new Error("KIT_KEYCLOAK_ADMIN_API_URL 必须指向同一 Keycloak Realm 的 /admin/realms/<realm> URL");
	}
	return url.href;
}

function isOidcRedirectUri(value: string): boolean {
	const url = URL.parse(value);
	return Boolean(url && isKeycloakBrowserUrl(url) && url.href === value && !/[?#*]/.test(value));
}

function parseOidcGroups(env: NodeJS.ProcessEnv, redirectUris: string[]): OidcGroups | undefined {
	const admin = env.KIT_OIDC_ADMIN_GROUP?.trim() || undefined;
	const user = env.KIT_OIDC_USER_GROUP?.trim() || undefined;
	const adminRedirectUri = env.KIT_OIDC_ADMIN_REDIRECT_URI?.trim() || undefined;
	if (!admin && !user && !adminRedirectUri) return undefined;
	const groupPath = /^\/[^/\p{Cc}]+(?:\/[^/\p{Cc}]+)*$/u;
	if (admin && admin === user)
		throw new Error("KIT_OIDC_ADMIN_GROUP 和 KIT_OIDC_USER_GROUP 必须是不同的完整 Group 路径");
	if ((admin && !groupPath.test(admin)) || (user && !groupPath.test(user)))
		throw new Error("KIT_OIDC_ADMIN_GROUP 和 KIT_OIDC_USER_GROUP 须为 Keycloak 完整 Group 路径");
	if (adminRedirectUri && (!isOidcRedirectUri(adminRedirectUri) || redirectUris.includes(adminRedirectUri)))
		throw new Error("KIT_OIDC_ADMIN_REDIRECT_URI 须登记独立且精确的 Console 回调地址");
	return { admin, user, adminRedirectUri };
}

function loginSwitch(env: NodeJS.ProcessEnv, key: string, fallback = true) {
	const value = env[key]?.trim();
	if (value === undefined) return fallback;
	if (value === "true") return true;
	if (value === "false") return false;
	throw new Error(`${key} 只能是 true|false`);
}

function parseOidcClient(env: NodeJS.ProcessEnv): OidcClient {
	const clientType = env.KIT_OIDC_CLIENT_TYPE?.trim() || "public";
	if (clientType === "public") {
		const groups = parseOidcGroups(env, []);
		return groups ? { clientType, groups } : { clientType };
	}
	if (clientType !== "confidential") throw new Error("KIT_OIDC_CLIENT_TYPE 只能是 public|confidential");
	const clientSecret = env.KIT_OIDC_CLIENT_SECRET;
	if (!clientSecret?.trim()) throw new Error("机密客户端必须配置 KIT_OIDC_CLIENT_SECRET");
	const parEnabled = env.KIT_OIDC_PAR_ENABLED?.trim() || "false";
	if (parEnabled !== "true" && parEnabled !== "false") {
		throw new Error("KIT_OIDC_PAR_ENABLED 只能是 true|false");
	}
	const redirectUris = (env.KIT_OIDC_REDIRECT_URIS ?? "").split(",").map((item) => item.trim());
	for (const uri of redirectUris) {
		if (!isOidcRedirectUri(uri)) {
			throw new Error(
				"KIT_OIDC_REDIRECT_URIS 须列出精确的 HTTPS 网页回调地址（本地回环可用 HTTP），不含查询、片段和通配符",
			);
		}
	}
	const groups = parseOidcGroups(env, redirectUris);
	return {
		clientType,
		clientSecret,
		redirectUris: [...new Set(redirectUris)],
		parEnabled: parEnabled === "true",
		groups,
	};
}

function parseOidc(env: NodeJS.ProcessEnv): OidcConfig {
	const client = parseOidcClient(env);
	const issuer = env.KIT_OIDC_ISSUER?.trim();
	const clientId = env.KIT_OIDC_CLIENT_ID?.trim();
	const audience = env.KIT_OIDC_AUDIENCE?.trim();
	if (!issuer || !clientId || !audience)
		throw new Error("KIT_OIDC_ISSUER、KIT_OIDC_CLIENT_ID 和 KIT_OIDC_AUDIENCE 必须一起配置");
	const url = URL.parse(issuer);
	if (
		!url ||
		!isKeycloakBrowserUrl(url) ||
		url.search ||
		url.hash ||
		url.href !== issuer ||
		!KEYCLOAK_REALM_PATH.test(url.pathname)
	) {
		throw new Error("KIT_OIDC_ISSUER 必须是 Keycloak Realm 的 HTTPS issuer；本地回环地址支持 HTTP");
	}
	if (clientId === audience) throw new Error("KIT_OIDC_AUDIENCE 必须与 KIT_OIDC_CLIENT_ID 不同");
	const legacyUnbindsReviewed = env.KIT_OIDC_LEGACY_UNBINDS_REVIEWED?.trim();
	if (legacyUnbindsReviewed && legacyUnbindsReviewed !== "true" && legacyUnbindsReviewed !== "false")
		throw new Error("KIT_OIDC_LEGACY_UNBINDS_REVIEWED 只能是 true|false");
	return {
		...client,
		issuer,
		clientId,
		audience,
		adminUsersUrl: parseKeycloakUsersUrl(issuer, env.KIT_KEYCLOAK_USERS_URL),
		adminApiUrl: parseKeycloakAdminApiUrl(issuer, env.KIT_KEYCLOAK_ADMIN_API_URL),
		legacyUnbindsReviewed: legacyUnbindsReviewed === "true",
	};
}

function parseBailianCredentials(env: NodeJS.ProcessEnv): BailianCredentials | undefined {
	const apiKey = env.BAILIAN_API_KEY?.trim() || undefined;
	if (!apiKey) return undefined;
	const baseUrl = env.BAILIAN_BASE_URL?.trim() || undefined;
	const workspaceId = env.BAILIAN_WORKSPACE_ID?.trim() || undefined;
	return { apiKey, ...(baseUrl ? { baseUrl } : {}), ...(workspaceId ? { workspaceId } : {}) };
}

function resolveGateway(mode: ServerConfig["gatewayMode"], bailian: BailianCredentials | undefined): "mock" | "sdk" {
	const hasCreds = Boolean(bailian?.apiKey && (bailian.baseUrl || bailian.workspaceId));
	const resolved: "mock" | "sdk" = mode === "auto" ? (hasCreds ? "sdk" : "mock") : mode;
	if (resolved === "sdk" && !hasCreds) {
		throw new Error("KIT_GATEWAY=sdk 需要 BAILIAN_API_KEY 与 (BAILIAN_BASE_URL 或 BAILIAN_WORKSPACE_ID)");
	}
	return resolved;
}

function parseCorsOrigins(env: NodeJS.ProcessEnv): string[] {
	return (env.KIT_CORS_ORIGINS?.trim() || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

function parseSessionCookie(env: NodeJS.ProcessEnv, corsOrigins: string[]): ServerConfig["sessionCookie"] {
	const sameSite = env.KIT_SESSION_COOKIE_SAME_SITE?.trim().toLowerCase() || "lax";
	if (sameSite !== "lax" && sameSite !== "none") throw new Error("KIT_SESSION_COOKIE_SAME_SITE 须为 lax 或 none");
	if (sameSite === "none" && (!corsOrigins.length || corsOrigins.some((entry) => !/^https:\/\/[^/*]+$/.test(entry)))) {
		throw new Error("跨站会话 Cookie 需要在 KIT_CORS_ORIGINS 指定完整的 HTTPS 来源");
	}
	const name = env.KIT_SESSION_COOKIE_NAME?.trim();
	if (name && !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(name)) throw new Error("KIT_SESSION_COOKIE_NAME 无效");
	return { sameSite: sameSite === "none" ? "None" : "Lax", ...(name ? { name } : {}) };
}

/** 体积/速率/超时类配置集中解析：`loadConfig` 只负责组装，避免单函数里堆满 `||` 分支。 */
function parseLimits(env: NodeJS.ProcessEnv) {
	return {
		uploadMaxBytes: Number(env.KIT_UPLOAD_MAX_BYTES || UPLOAD_MAX_BYTES),
		bodyLimitBytes: Number(env.KIT_BODY_LIMIT_BYTES || 1024 * 1024),
		rateLimitRps: Number(env.KIT_RATE_LIMIT_RPS ?? 20),
		rateLimitBurst: Number(env.KIT_RATE_LIMIT_BURST ?? 60),
		fileScanTimeoutMs: Number(env.KIT_FILE_SCAN_TIMEOUT_MS ?? 20_000),
		mockFileScanDelayMs: Number(env.KIT_MOCK_FILE_SCAN_DELAY_MS ?? 0),
		pingIntervalMs: Number(env.KIT_PING_INTERVAL_MS || 15_000),
		pingTimeoutMs: Number(env.KIT_PING_TIMEOUT_MS || 45_000),
	};
}

function parseEvalWorkspaces(env: NodeJS.ProcessEnv): string[] {
	return (env.KIT_EVAL_WORKSPACES ?? "")
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => resolve(p));
}

const DEFAULT_MONGODB_URL = "mongodb://127.0.0.1:27017/kit";

/** 从连接串取出数据库名。支持多主机副本集，不依赖 WHATWG URL（其无法解析 host1,host2 形式）。 */
function mongoDatabaseName(url: string): string | undefined {
	const protocol = /^(mongodb(?:\+srv)?):\/\//i.exec(url);
	if (!protocol) return undefined;
	const rest = url.slice(protocol[0].length);
	const slash = rest.indexOf("/");
	if (slash < 0) return undefined;
	const name = (rest.slice(slash + 1).split("?")[0] ?? "").split("#")[0] ?? "";
	return name || undefined;
}

function parseMongo(env: NodeJS.ProcessEnv): MongoConfig | undefined {
	const raw = env.KIT_MONGODB_URL?.trim();
	if (raw === "off") return undefined;
	const url = raw || DEFAULT_MONGODB_URL;
	if (!/^(mongodb(?:\+srv)?):\/\//i.test(url)) {
		throw new Error("KIT_MONGODB_URL 必须以 mongodb:// 或 mongodb+srv:// 开头");
	}
	if (!mongoDatabaseName(url)) {
		throw new Error("KIT_MONGODB_URL 必须包含数据库名");
	}
	return { url };
}

function parseQuotaDefaultMonthly(env: NodeJS.ProcessEnv): number | undefined {
	const raw = env.KIT_QUOTA_DEFAULT_MONTHLY?.trim();
	if (!raw) return undefined;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < -1) {
		throw new Error(`KIT_QUOTA_DEFAULT_MONTHLY 只能是 >= -1 的整数（-1=不限量），收到：${raw}`);
	}
	return value;
}

const remoteDatabases = {
	mysql: { schemes: ["mysql:"], port: 3306 },
	postgres: { schemes: ["postgresql:", "postgres:"], port: 5432 },
};

function parseDatabaseAddress(value: string, driver: keyof typeof remoteDatabases): DatabaseAddress {
	const { schemes, port } = remoteDatabases[driver];
	try {
		const url = new URL(value);
		const name = decodeURIComponent(url.pathname.slice(1));
		if (!schemes.includes(url.protocol) || !url.hostname || !url.username || !name || name.includes("/") || url.hash) {
			throw new Error();
		}
		const ssl = url.searchParams.get("ssl");
		if ([...url.searchParams.keys()].some((key) => key !== "ssl") || (ssl !== null && ssl !== "true")) {
			throw new Error();
		}
		return {
			host: url.hostname.replace(/^\[|\]$/g, ""),
			port: Number(url.port || port),
			user: decodeURIComponent(url.username),
			password: decodeURIComponent(url.password),
			name,
			ssl: ssl === "true",
		};
	} catch {
		throw new Error(`KIT_DATABASE_URL 必须为包含用户名和数据库名的 ${schemes[0]}// URL，可选参数为 ssl=true`);
	}
}

function parsePositiveInt(env: NodeJS.ProcessEnv, key: string, fallback: number) {
	const raw = env[key]?.trim();
	const value = raw ? Number(raw) : fallback;
	if (!Number.isInteger(value) || value <= 0) throw new Error(`${key} 必须是正整数`);
	return value;
}

function parseClock(value: string, key: string) {
	const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
	if (!match) throw new Error(`${key} 必须是 HH:mm`);
	return Number(match[1]) * 60 + Number(match[2]);
}

function clockText(totalMinutes: number) {
	const hour = Math.floor(totalMinutes / 60);
	const minute = totalMinutes % 60;
	return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** 窗口前三分之二优先核前三类，后三分之一留给其余主会话。默认 00:00–06:00 时切段点是 04:00。 */
function restMinutesOf(startMinutes: number, untilMinutes: number) {
	const span = untilMinutes - startMinutes;
	const rest = startMinutes + Math.floor((span * 2) / 3);
	if (rest <= startMinutes) return Math.min(startMinutes + 1, untilMinutes);
	if (rest >= untilMinutes) return untilMinutes;
	return rest;
}

function parseTimeZone(value: string) {
	try {
		Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
	} catch {
		throw new Error("KIT_SESSION_RECONCILE_TZ 必须是有效时区");
	}
	return value;
}

function parseSessionReconcile(env: NodeJS.ProcessEnv): SessionReconcileConfig {
	const enabled = loginSwitch(env, "KIT_SESSION_RECONCILE_ENABLED");
	const timeZone = parseTimeZone(env.KIT_SESSION_RECONCILE_TZ?.trim() || "Asia/Shanghai");
	const startAt = env.KIT_SESSION_RECONCILE_START_AT?.trim() || "00:00";
	const until = env.KIT_SESSION_RECONCILE_UNTIL?.trim() || "06:00";
	const startMinutes = parseClock(startAt, "KIT_SESSION_RECONCILE_START_AT");
	const untilMinutes = parseClock(until, "KIT_SESSION_RECONCILE_UNTIL");
	if (untilMinutes <= startMinutes)
		throw new Error("KIT_SESSION_RECONCILE_UNTIL 必须晚于窗口开始时刻，且窗口不能跨过当天午夜");
	const restAt = clockText(restMinutesOf(startMinutes, untilMinutes));
	const concurrency = parsePositiveInt(env, "KIT_SESSION_RECONCILE_CONCURRENCY", 50);
	return {
		enabled,
		timeZone,
		startAt,
		restAt,
		until,
		concurrency,
		startHour: Math.floor(startMinutes / 60),
		startMinute: startMinutes % 60,
	};
}

function parseSessionMessageSync(env: NodeJS.ProcessEnv): {
	sessionMessageSyncMode: "stream" | "webhook";
	webhookPublicUrl?: string;
} {
	const mode = env.KIT_SESSION_MESSAGE_SYNC_MODE?.trim() || "stream";
	if (mode !== "stream" && mode !== "webhook") {
		throw new Error("KIT_SESSION_MESSAGE_SYNC_MODE 只能是 stream 或 webhook");
	}
	const requested = env.KIT_WEBHOOK_PUBLIC_URL?.trim().replace(/\/+$/, "") || undefined;
	if (mode === "webhook" && !requested) {
		throw new Error("KIT_SESSION_MESSAGE_SYNC_MODE=webhook 必须配置 KIT_WEBHOOK_PUBLIC_URL");
	}
	return {
		sessionMessageSyncMode: mode,
		...(mode === "webhook" && requested ? { webhookPublicUrl: requested } : {}),
	};
}

function parseDatabase(env: NodeJS.ProcessEnv): DatabaseConfig {
	const configured = env.KIT_DB_DRIVER?.trim() || "sqlite";
	const driver = configured === "pg" ? "postgres" : configured;
	if (driver === "sqlite") return { driver };
	if (driver !== "mysql" && driver !== "postgres") {
		throw new Error("KIT_DB_DRIVER 只能是 sqlite、mysql 或 postgres（pg）");
	}
	const value = env.KIT_DATABASE_URL?.trim();
	if (!value) throw new Error(`选择 ${driver} 时必须配置 KIT_DATABASE_URL`);
	return { driver, ...parseDatabaseAddress(value, driver) };
}

function parseDeviceWorker(env: NodeJS.ProcessEnv): ServerConfig["deviceWorker"] {
	const path = env.KIT_DEVICE_WORKER_DIR?.trim();
	if (!path || path === "off") return;
	const ttl = env.KIT_DEVICE_JOB_TTL_MS?.trim();
	const ttlMs = ttl ? Number(ttl) : undefined;
	if (ttlMs !== undefined && (!Number.isSafeInteger(ttlMs) || ttlMs < 30000 || ttlMs > 86_400_000))
		throw new Error("KIT_DEVICE_JOB_TTL_MS 范围为 30000 至 86400000 毫秒");
	return { directory: resolve(path), ...(ttlMs && { ttlMs }) };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
	const mode = parseGatewayMode(env);
	const bailian = parseBailianCredentials(env);
	const resolvedGateway = resolveGateway(mode, bailian);
	const database = parseDatabase(env);
	const agentAccessMode = env.KIT_AGENT_ACCESS_MODE?.trim() || "enforced";
	if (agentAccessMode !== "prepare" && agentAccessMode !== "enforced")
		throw new Error("KIT_AGENT_ACCESS_MODE 只能是 prepare 或 enforced");
	const corsOrigins = parseCorsOrigins(env);
	const legacyMode = env.KIT_AUTH_MODE?.trim();
	if (legacyMode && legacyMode !== "member" && legacyMode !== "oidc") {
		throw new Error("KIT_AUTH_MODE 无效，支持的历史配置为 member 或 oidc");
	}
	const ssoEnabled = (env.KIT_SSO_ENABLED?.trim() || env.KIT_KEYCLOAK_ENABLED?.trim()) !== "false";
	const oidc = ssoEnabled ? parseOidc(env) : undefined;
	const dataDir = resolve(env.KIT_DATA_DIR?.trim() || ".data");
	mkdirSync(dataDir, { recursive: true });
	const publicBaseUrl = (env.KIT_PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "");
	const messageSync = parseSessionMessageSync(env);
	const webhookSigningSecret = env.KIT_WEBHOOK_SIGNING_SECRET?.trim() || undefined;
	if (webhookSigningSecret && !webhookSigningSecret.startsWith("whsec_")) {
		throw new Error("KIT_WEBHOOK_SIGNING_SECRET 必须以 whsec_ 开头");
	}
	const mongodb = parseMongo(env);
	const sessionReconcile = parseSessionReconcile(env);

	return {
		port: Number(env.PORT?.trim() || 8787),
		dataDir,
		deviceWorker: parseDeviceWorker(env),
		database,
		agentAccessMode,
		authMode: oidc ? "oidc" : "member",
		passwordLogin: loginSwitch(env, "KIT_MEMBER_PASSWORD_LOGIN_ENABLED"),
		memberRegistration: loginSwitch(env, "KIT_MEMBER_REGISTRATION_ENABLED", false),
		adminPasswordLogin: loginSwitch(env, "KIT_ADMIN_PASSWORD_LOGIN_ENABLED"),
		oidc,
		corsOrigins,
		sessionCookie: parseSessionCookie(env, corsOrigins),
		gatewayMode: mode,
		resolvedGateway,
		...(bailian ? { bailian } : {}),
		confirmSecret: env.KIT_CONFIRM_SECRET?.trim() || randomBytes(24).toString("hex"),
		publicBaseUrl,
		...messageSync,
		...(webhookSigningSecret ? { webhookSigningSecret } : {}),
		sessionMessageSync:
			messageSync.sessionMessageSyncMode === "webhook" && Boolean(webhookSigningSecret && messageSync.webhookPublicUrl),
		...(mongodb ? { mongodb } : {}),
		sessionReconcile,
		webRoot: env.KIT_WEB_ROOT?.trim() ? resolve(env.KIT_WEB_ROOT.trim()) : undefined,
		adminPrincipals: parseAdminPrincipals(env),
		evalWorkspaces: parseEvalWorkspaces(env),
		...(() => {
			const quotaDefaultMonthly = parseQuotaDefaultMonthly(env);
			return quotaDefaultMonthly == null ? {} : { quotaDefaultMonthly };
		})(),
		...parseLimits(env),
	};
}

/** 日志/错误脱敏：任何疑似凭据的串都打码。 */
export function redactSecrets(input: string): string {
	return input
		.replace(/(sk-[A-Za-z0-9_-]{6,})/g, "sk-***")
		.replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, "$1***")
		.replace(/kit_member_[A-Za-z0-9_-]{43}/g, "kit_member_***")
		.replace(/(api[_-]?key["']?\s*[:=]\s*["']?)[A-Za-z0-9._-]{8,}/gi, "$1***")
		.replace(/whsec_[A-Za-z0-9+/=_-]{8,}/g, "whsec_***")
		.replace(/LTAI[A-Za-z0-9]{8,}/g, "LTAI***")
		.replace(/(mongodb(?:\+srv)?:\/\/)([^:\s]+):([^\r\n]*)@/gi, "$1$2:***@");
}
