import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { LocalFileToolOptions } from "@openagentkit/collaboration-sdk/node";
import { UPLOAD_MAX_BYTES } from "@openagentkit/sdk/protocol";
import { z } from "zod";

export interface BailianCredentials {
	apiKey: string;
	baseUrl?: string;
	workspaceId?: string;
}

export interface AgentsChatConfig {
	enabled: boolean;
	bindings: ReadonlyMap<string, string>;
	fileRoots: ReadonlyMap<string, AgentsFileAccess>;
	credentials?: { apiKey: string; baseUrl: string };
}

export interface AgentsFileAccess {
	shared?: string;
	members?: ReadonlyMap<string, Omit<LocalFileToolOptions, "bash"> & { bash?: boolean }>;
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

export interface OidcConfig {
	issuer: string;
	clientId: string;
	audience: string;
	adminUsersUrl: string;
}

export interface ServerConfig {
	port: number;
	dataDir: string;
	database: DatabaseConfig;
	adminToken: string;
	jwtSecret?: string;
	/** 默认要求成员或可信 JWT 身份；匿名演示必须显式开启。 */
	authMode: "member" | "anonymous" | "oidc";
	passwordLogin: boolean;
	oidc?: OidcConfig;
	corsOrigins: string[];
	gatewayMode: "auto" | "mock" | "sdk";
	/** 解析后的实际 gateway 模式（auto 时按凭据有无决定） */
	resolvedGateway: "mock" | "sdk";
	bailian?: BailianCredentials;
	agentsChat?: AgentsChatConfig;
	maChatFileRoots?: ReadonlyMap<string, AgentsFileAccess>;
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
	/** 管理端令牌与角色：`ADMIN_TOKEN` 恒为 admin，`KIT_ADMIN_TOKENS` 可追加 admin/auditor。 */
	adminPrincipals: AdminPrincipal[];
	/** 默认月度 Credits（`KIT_QUOTA_DEFAULT_MONTHLY`）；仅在政策行未被人工改过时生效。 */
	quotaDefaultMonthly?: number;
	/** 评测 workspace 根目录列表（`KIT_EVAL_WORKSPACES` 逗号分隔）：控制面只读浏览用。 */
	evalWorkspaces: string[];
}

/** 管理端主体：auditor 是只读角色（审计与运营查看），不能触发任何写/破坏性动作。 */
export interface AdminPrincipal {
	token: string;
	role: "admin" | "auditor";
}

/**
 * 解析 `KIT_ADMIN_TOKENS`：`<token>:<role>` 逗号分隔，role 省略为 admin。
 * 令牌只用于比较，不落库、不进日志；审计里记的是 `admin:<指纹>`。
 */
export function parseAdminPrincipals(env: NodeJS.ProcessEnv): AdminPrincipal[] {
	const out: AdminPrincipal[] = [];
	const primary = env.ADMIN_TOKEN?.trim();
	if (primary) out.push({ token: primary, role: "admin" });
	for (const entry of (env.KIT_ADMIN_TOKENS ?? "").split(",")) {
		const item = entry.trim();
		if (!item) continue;
		const sep = item.lastIndexOf(":");
		const role = (sep > 0 ? item.slice(sep + 1) : "admin").trim();
		const token = (sep > 0 ? item.slice(0, sep) : item).trim();
		if (!token) continue;
		if (role !== "admin" && role !== "auditor") {
			throw new Error(`KIT_ADMIN_TOKENS 角色只能是 admin|auditor，收到：${role}`);
		}
		out.push({ token, role });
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

function parseAuthMode(env: NodeJS.ProcessEnv): ServerConfig["authMode"] {
	const mode = env.KIT_AUTH_MODE?.trim() || "member";
	if (mode !== "member" && mode !== "anonymous" && mode !== "oidc")
		throw new Error("KIT_AUTH_MODE 只能是 member|anonymous|oidc");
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

function parseOidc(env: NodeJS.ProcessEnv, mode: ServerConfig["authMode"]): OidcConfig | undefined {
	const issuer = env.KIT_OIDC_ISSUER?.trim();
	const clientId = env.KIT_OIDC_CLIENT_ID?.trim();
	const audience = env.KIT_OIDC_AUDIENCE?.trim();
	if (!issuer && !clientId && !audience && mode !== "oidc") return undefined;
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
	return { issuer, clientId, audience, adminUsersUrl: parseKeycloakUsersUrl(issuer, env.KIT_KEYCLOAK_USERS_URL) };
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

function parseAgentsBindings(raw: string | undefined): ReadonlyMap<string, string> {
	if (!raw) return new Map();
	try {
		const value: unknown = JSON.parse(raw);
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
		const entries = Object.entries(value);
		if (entries.some(([slug, id]) => !slug.trim() || typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)))
			throw new Error();
		return new Map(entries);
	} catch {
		throw new Error("KIT_AGENTS_CHAT_BINDINGS 必须是 Catalog slug 到 Agents API Agent ID 的 JSON 对象");
	}
}

function agentsBaseUrl(env: NodeJS.ProcessEnv, workspaceId?: string): string | undefined {
	const baseUrl =
		env.BAILIAN_AGENTS_BASE_URL?.trim() ||
		(workspaceId && `https://${workspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`);
	if (!baseUrl) return;
	try {
		const url = new URL(baseUrl);
		if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error();
		return baseUrl.replace(/\/+$/, "");
	} catch {
		throw new Error("BAILIAN_AGENTS_BASE_URL 必须是无凭据、查询与片段的 HTTPS 地址");
	}
}

const absoluteDirectory = z
	.string()
	.refine((path) => isAbsolute(path) && !path.includes("\0"))
	.transform((path) => resolve(path));
const readOnlyFileRoot = absoluteDirectory.transform((root) => ({ root }));
const memberFileRoot = z.union([
	readOnlyFileRoot,
	z
		.strictObject({
			path: absoluteDirectory,
			writable_roots: z.array(absoluteDirectory).optional(),
			bash: z.boolean().optional(),
		})
		.transform(({ path, writable_roots, bash }) => ({
			root: path,
			writableRoots: writable_roots,
			...(bash ? { bash } : {}),
		})),
]);
const fileAccess = z.union([
	absoluteDirectory,
	z.strictObject({
		shared: absoluteDirectory.optional(),
		member_roots: z.record(z.string().min(1).max(128), memberFileRoot),
	}),
]);

function parseAgentsFileRoots(raw: string | undefined, bindings: ReadonlyMap<string, string>) {
	if (!raw) return new Map<string, AgentsFileAccess>();
	try {
		const value = z.record(z.string(), fileAccess).parse(JSON.parse(raw));
		return new Map<string, AgentsFileAccess>(
			Object.entries(value).map(([slug, access]) => {
				if (!bindings.has(slug)) throw new Error();
				const scope =
					typeof access === "string"
						? { shared: access }
						: { shared: access.shared, members: new Map(Object.entries(access.member_roots)) };
				return [slug, scope];
			}),
		);
	} catch {
		throw new Error("KIT_AGENTS_CHAT_FILE_ROOTS 必须为已绑定条目提供共享目录或按成员 ID 指定的绝对目录");
	}
}

const maMemberRoot = memberFileRoot.refine((grant) => {
	if (!("writableRoots" in grant)) return true;
	return (grant.writableRoots ?? []).every((directory) => {
		const path = relative(grant.root, directory);
		return !isAbsolute(path) && !path.split(sep).some((part) => part.startsWith("."));
	});
});
const maFileRoots = z.record(
	z.string().min(1),
	z.strictObject({ member_roots: z.record(z.string().min(1).max(128), maMemberRoot) }),
);

function parseMaFileRoots(raw: string | undefined) {
	if (!raw) return new Map<string, AgentsFileAccess>();
	try {
		const value = maFileRoots.parse(JSON.parse(raw));
		return new Map<string, AgentsFileAccess>(
			Object.entries(value).map(([slug, access]) => [slug, { members: new Map(Object.entries(access.member_roots)) }]),
		);
	} catch {
		throw new Error("KIT_MA_CHAT_FILE_ROOTS 须按目录入口和成员 ID 配置绝对路径及可选的 writable_roots、bash 授权");
	}
}

function parseAgentsChat(env: NodeJS.ProcessEnv, bailian?: BailianCredentials): AgentsChatConfig {
	const flag = env.KIT_AGENTS_CHAT_ENABLED?.trim() || "false";
	if (flag !== "true" && flag !== "false") throw new Error("KIT_AGENTS_CHAT_ENABLED 只能是 true 或 false");
	const bindings = parseAgentsBindings(env.KIT_AGENTS_CHAT_BINDINGS?.trim());
	const baseUrl = agentsBaseUrl(env, bailian?.workspaceId);
	const credentials = bailian?.apiKey && baseUrl ? { apiKey: bailian.apiKey, baseUrl } : undefined;
	if (flag === "true" && (!credentials || !bindings.size))
		throw new Error("开启 Agents API 对话需要配置百炼凭据、兼容 API 地址和 Catalog 绑定");
	return {
		enabled: flag === "true",
		bindings,
		credentials,
		fileRoots: parseAgentsFileRoots(env.KIT_AGENTS_CHAT_FILE_ROOTS?.trim(), bindings),
	};
}

function parseCorsOrigins(env: NodeJS.ProcessEnv): string[] {
	return (env.KIT_CORS_ORIGINS?.trim() || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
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
	const keycloakEnabled = env.KIT_KEYCLOAK_ENABLED?.trim() !== "false";
	const configuredAuthMode = parseAuthMode(env);
	const authMode = !keycloakEnabled && configuredAuthMode === "oidc" ? "member" : configuredAuthMode;
	const oidc = keycloakEnabled ? parseOidc(env, authMode) : undefined;
	const dataDir = resolve(env.KIT_DATA_DIR?.trim() || ".data");
	mkdirSync(dataDir, { recursive: true });

	return {
		port: Number(env.PORT?.trim() || 8787),
		dataDir,
		database,
		adminToken: env.ADMIN_TOKEN?.trim() || "",
		jwtSecret: env.KIT_JWT_SECRET?.trim() || undefined,
		authMode,
		passwordLogin: authMode !== "oidc" || env.KIT_OIDC_PASSWORD_LOGIN?.trim() === "true",
		...(oidc ? { oidc } : {}),
		corsOrigins: parseCorsOrigins(env),
		gatewayMode: mode,
		resolvedGateway,
		...(bailian ? { bailian } : {}),
		agentsChat: parseAgentsChat(env, bailian),
		maChatFileRoots: parseMaFileRoots(env.KIT_MA_CHAT_FILE_ROOTS?.trim()),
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
		.replace(/(api[_-]?key["']?\s*[:=]\s*["']?)[A-Za-z0-9._-]{8,}/gi, "$1***");
}
