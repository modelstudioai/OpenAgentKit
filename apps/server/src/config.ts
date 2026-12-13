import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { UPLOAD_MAX_BYTES } from "@openagentkit/sdk/protocol";

export interface BailianCredentials {
	apiKey: string;
	baseUrl?: string;
	workspaceId?: string;
}

export interface McpAppConfig {
	agentId: string;
	serverId: string;
	url: string;
	token: string;
	tools: ReadonlySet<string>;
	launchTool?: string;
	kind?: "training";
}

function parseMcpAppBindings(env: NodeJS.ProcessEnv): McpAppConfig[] {
	const legacy = parseMcpAppConfig(env);
	const raw = env.KIT_MCP_APP_BINDINGS?.trim();
	if (!raw) return legacy ? [legacy] : [];
	const validName = (name: unknown): name is string => typeof name === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(name);
	try {
		const values: unknown = JSON.parse(raw);
		if (!Array.isArray(values) || values.length > 32) throw new Error();
		const bindings: McpAppConfig[] = legacy ? [legacy] : [];
		for (const { agentId, serverId, url: endpoint, token, launchTool, kind, tools } of values) {
			const url = typeof endpoint === "string" && URL.parse(endpoint);
			if (
				!validName(agentId) ||
				!validName(serverId) ||
				!validName(launchTool) ||
				!url ||
				url.protocol !== "https:" ||
				url.username ||
				url.password ||
				url.search ||
				url.hash ||
				typeof token !== "string" ||
				!token.trim() ||
				!Array.isArray(tools) ||
				!tools.every(validName) ||
				(kind !== undefined && kind !== "training") ||
				bindings.some(
					(item) =>
						item.agentId === agentId &&
						item.serverId === serverId &&
						(!item.launchTool || item.launchTool === launchTool),
				)
			)
				throw new Error();
			bindings.push({ agentId, serverId, url: url.href, token, launchTool, kind, tools: new Set(tools) });
		}
		return bindings;
	} catch {
		throw new Error(
			"KIT_MCP_APP_BINDINGS 必须配置不同的 Agent、MCP 服务和启动工具组合，以及 HTTPS 地址、令牌和工具白名单",
		);
	}
}

function parseMcpAppConfig(env: NodeJS.ProcessEnv): McpAppConfig | undefined {
	const agentId = env.KIT_MCP_APP_AGENT_ID?.trim();
	const serverId = env.KIT_MCP_APP_SERVER_ID?.trim();
	const endpoint = env.KIT_MCP_APP_URL?.trim();
	const token = env.KIT_MCP_APP_TOKEN?.trim();
	const tools = env.KIT_MCP_APP_TOOLS?.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
	if (!agentId && !serverId && !endpoint && !token && !tools?.length) return;
	const url = endpoint ? URL.parse(endpoint) : null;
	if (
		!agentId ||
		!serverId ||
		!url ||
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		!token ||
		!tools?.length ||
		tools.some((name) => !/^[A-Za-z0-9_.-]{1,128}$/.test(name))
	) {
		throw new Error("KIT_MCP_APP_* 需要有效的 Agent ID、MCP 服务 ID、HTTPS 地址、令牌和工具白名单");
	}
	return { agentId, serverId, url: url.href, token, tools: new Set(tools) };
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

type OidcClient =
	| { clientType: "public" }
	| {
			clientType: "confidential";
			clientSecret: string;
			redirectUris: string[];
			parEnabled: boolean;
			groups?: { admin: string; user: string; adminRedirectUri: string };
	  };

export type OidcConfig = OidcClient & {
	issuer: string;
	clientId: string;
	audience: string;
	adminUsersUrl: string;
	adminApiUrl: string;
	legacyUnbindsReviewed: boolean;
};

export interface ServerConfig {
	port: number;
	dataDir: string;
	database: DatabaseConfig;
	agentAccessMode?: "prepare" | "enforced";
	adminToken: string;
	readonly authMode: "member" | "oidc";
	readonly passwordLogin: true;
	oidc?: OidcConfig;
	corsOrigins: string[];
	sessionCookie: { sameSite: "Lax" | "None"; name?: string };
	gatewayMode: "auto" | "mock" | "sdk";
	/** 解析后的实际 gateway 模式（auto 时按凭据有无决定） */
	resolvedGateway: "mock" | "sdk";
	bailian?: BailianCredentials;
	mcpApp?: McpAppConfig;
	mcpApps?: McpAppConfig[];
	mcpTrainingFiles?: ReadonlySet<string>;
	confirmSecret: string;
	pingIntervalMs: number;
	pingTimeoutMs: number;
	/** 对外公开 base url；空串表示「与访问者同源」（反代/壳注入场景） */
	publicBaseUrl: string;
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
	/** `ADMIN_TOKEN` 和 `KIT_ADMIN_TOKENS` 配置的有效管理员令牌。 */
	adminPrincipals: AdminPrincipal[];
	/** 默认月度 Credits（`KIT_QUOTA_DEFAULT_MONTHLY`）；仅在政策行未被人工改过时生效。 */
	quotaDefaultMonthly?: number;
	/** 评测 workspace 根目录列表（`KIT_EVAL_WORKSPACES` 逗号分隔）：控制面只读浏览用。 */
	evalWorkspaces: string[];
}

export interface AdminPrincipal {
	token: string;
	role: "admin";
}

/**
 * 解析 `KIT_ADMIN_TOKENS`：`<token>:<role>` 逗号分隔，role 省略为 admin。
 * 旧的 :auditor 条目停用，但仍占用首次配置的位置。
 */
export function parseAdminPrincipals(env: NodeJS.ProcessEnv): AdminPrincipal[] {
	const out: AdminPrincipal[] = [];
	const primary = env.ADMIN_TOKEN?.trim();
	if (primary) out.push({ token: primary, role: "admin" });
	const seen = new Set(out.map(({ token }) => token));
	for (const entry of (env.KIT_ADMIN_TOKENS ?? "").split(",")) {
		const item = entry.trim();
		const sep = item.lastIndexOf(":");
		const [token, role]: [string, string] =
			sep > 0 ? [item.slice(0, sep).trim(), item.slice(sep + 1).trim()] : [item, "admin"];
		if (!token) continue;
		if (role !== "admin" && role !== "auditor") {
			throw new Error("KIT_ADMIN_TOKENS 只支持管理员令牌");
		}
		if (seen.has(token)) continue;
		seen.add(token);
		if (role === "admin") out.push({ token, role });
	}
	return out;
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
		!url.pathname.endsWith("/admin/realms/" + realm)
	) {
		throw new Error("KIT_KEYCLOAK_ADMIN_API_URL 必须指向同一 Keycloak Realm 的 /admin/realms/<realm> URL");
	}
	return url.href;
}

function isOidcRedirectUri(value: string): boolean {
	const url = URL.parse(value);
	return Boolean(url && isKeycloakBrowserUrl(url) && url.href === value && !/[?#*]/.test(value));
}

function parseOidcGroups(env: NodeJS.ProcessEnv, redirectUris: string[]) {
	const admin = env.KIT_OIDC_ADMIN_GROUP?.trim();
	const user = env.KIT_OIDC_USER_GROUP?.trim();
	const adminRedirectUri = env.KIT_OIDC_ADMIN_REDIRECT_URI?.trim();
	if (!admin && !user && !adminRedirectUri) return undefined;
	if (!admin || !user || !adminRedirectUri)
		throw new Error("KIT_OIDC_ADMIN_GROUP、KIT_OIDC_USER_GROUP 和 KIT_OIDC_ADMIN_REDIRECT_URI 必须一起配置");
	const groupPath = /^\/[^/\p{Cc}]+(?:\/[^/\p{Cc}]+)*$/u;
	if (admin === user || !groupPath.test(admin) || !groupPath.test(user))
		throw new Error("KIT_OIDC_ADMIN_GROUP 和 KIT_OIDC_USER_GROUP 必须是不同的 Keycloak 完整 Group 路径");
	if (!isOidcRedirectUri(adminRedirectUri) || redirectUris.includes(adminRedirectUri))
		throw new Error("KIT_OIDC_ADMIN_REDIRECT_URI 须登记独立且精确的 Console 回调地址");
	return { admin, user, adminRedirectUri };
}

function parseOidcClient(env: NodeJS.ProcessEnv): OidcClient {
	const clientType = env.KIT_OIDC_CLIENT_TYPE?.trim() || "public";
	if (clientType === "public") {
		if (env.KIT_OIDC_ADMIN_GROUP?.trim() || env.KIT_OIDC_USER_GROUP?.trim() || env.KIT_OIDC_ADMIN_REDIRECT_URI?.trim())
			throw new Error("管理员 Keycloak 登录需要 KIT_OIDC_CLIENT_TYPE=confidential");
		return { clientType };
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

	return {
		port: Number(env.PORT?.trim() || 8787),
		dataDir,
		database,
		agentAccessMode,
		adminToken: env.ADMIN_TOKEN?.trim() || "",
		authMode: oidc ? "oidc" : "member",
		passwordLogin: true,
		oidc,
		corsOrigins,
		sessionCookie: parseSessionCookie(env, corsOrigins),
		gatewayMode: mode,
		resolvedGateway,
		...(bailian ? { bailian } : {}),
		mcpApps: resolvedGateway === "sdk" ? parseMcpAppBindings(env) : [],
		mcpTrainingFiles: new Set(
			env.KIT_MCP_TRAINING_FILE_IDS?.split(",")
				.map((id) => id.trim())
				.filter(Boolean),
		),
		confirmSecret: env.KIT_CONFIRM_SECRET?.trim() || randomBytes(24).toString("hex"),
		publicBaseUrl: (env.KIT_PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, ""),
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
		.replace(/(api[_-]?key["']?\s*[:=]\s*["']?)[A-Za-z0-9._-]{8,}/gi, "$1***");
}
