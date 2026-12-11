type SsoProfile = {
	/** 是否开启企业登录，默认开启。关闭时员工使用 Kit 账密。对应 `KIT_SSO_ENABLED`。 */
	enabled?: boolean;
};

type KitProfile = {
	/** 百炼 Provider 的接入配置。 */
	provider?: {
		/**
		 * 网关模式，默认 `auto`。百炼凭据齐全时自动使用 SDK，否则使用 Mock。
		 * `mock` 使用本地模拟，`sdk` 连接真实百炼。对应 `KIT_GATEWAY`。
		 */
		gateway?: "auto" | "mock" | "sdk";
	};
	/** Kit 登录认证配置。 */
	auth?: {
		/** 企业单点登录配置。 */
		sso?: SsoProfile;
		/** @deprecated 使用 `auth.sso`。 */
		keycloak?: SsoProfile;
	};
	/** Kit Server 的网络配置。 */
	server?: {
		/** HTTP 监听端口，默认 8787。开发环境的 `/api` 代理使用同一端口。对应 `PORT`。 */
		port?: number;
		/** 允许跨域访问 Kit Server 的网页来源，例如 `http://localhost:5173`。对应 `KIT_CORS_ORIGINS`。 */
		corsOrigins?: readonly string[];
	};
	/** React 体验页的本地开发配置。 */
	web?: {
		/** Vite 开发端口，默认 5173。本地联动的 Keycloak 用它配置回调地址。对应 `KIT_WEB_DEV_PORT`。 */
		devPort?: number;
	};
	/** Kit 持久化存储配置。 */
	storage?: {
		/** 本地数据目录，相对路径从仓库根目录解析。对应 `KIT_DATA_DIR`。 */
		dataDir?: string;
		/** 数据库类型，默认 `sqlite`。外部数据库通过 `KIT_DATABASE_URL` 指定连接地址。对应 `KIT_DB_DRIVER`。 */
		driver?: "sqlite" | "mysql" | "postgres";
	};
	/** 管理端评测结果的浏览配置。 */
	eval?: {
		/** 包含评测结果的 workspace 根目录列表，相对路径从仓库根目录解析。对应 `KIT_EVAL_WORKSPACES`。 */
		workspaces?: readonly string[];
	};
};

export type KitConfig = {
	defaults?: KitProfile;
	development?: KitProfile;
	production?: KitProfile;
};

type Field = [variable: string, accepts: (value: unknown) => boolean];
interface Fields {
	[key: string]: Field | Fields;
}

const isPort = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535;
const isBoolean = (value: unknown) => typeof value === "boolean";
const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isEnvList = (value: unknown) =>
	Array.isArray(value) && value.every((item) => isNonEmptyString(item) && !item.includes(","));

const fields: Fields = {
	provider: { gateway: ["KIT_GATEWAY", (value) => value === "auto" || value === "mock" || value === "sdk"] },
	auth: {
		sso: { enabled: ["KIT_SSO_ENABLED", isBoolean] },
		keycloak: { enabled: ["KIT_KEYCLOAK_ENABLED", isBoolean] },
	},
	server: { port: ["PORT", isPort], corsOrigins: ["KIT_CORS_ORIGINS", isEnvList] },
	web: { devPort: ["KIT_WEB_DEV_PORT", isPort] },
	storage: {
		dataDir: ["KIT_DATA_DIR", isNonEmptyString],
		driver: ["KIT_DB_DRIVER", (value) => value === "sqlite" || value === "mysql" || value === "postgres"],
	},
	eval: { workspaces: ["KIT_EVAL_WORKSPACES", isEnvList] },
};

function configObject(value: unknown, label: string): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} 必须为对象`);
	return value as Record<string, unknown>;
}

function applyProfile(schema: Fields, input: unknown, label: string, env: Record<string, string>) {
	if (input === undefined) return;
	for (const [key, value] of Object.entries(configObject(input, label))) {
		const fieldLabel = `${label}.${key}`;
		const field = Object.hasOwn(schema, key) ? schema[key] : undefined;
		if (!field) throw new Error(`${fieldLabel} 不是支持的配置项`);
		if (value === undefined) continue;
		if (!Array.isArray(field)) {
			applyProfile(field, value, fieldLabel, env);
			continue;
		}
		const [variable, accepts] = field;
		if (!accepts(value)) throw new Error(`${fieldLabel} 的值无效`);
		env[variable] = Array.isArray(value) ? value.join(",") : String(value);
	}
}

/** 仅映射允许的项目默认值，继续由既有 env 解析入口校验并消费。 */
export function kitConfigEnv(input: unknown, mode: "development" | "production"): Record<string, string> {
	const config = configObject(input, "kit.config.ts 的默认导出");
	for (const key of Object.keys(config)) {
		if (key !== "defaults" && key !== "development" && key !== "production")
			throw new Error(`kit.config.ts.${key} 不是支持的配置段`);
	}
	const env = {};
	for (const section of ["defaults", mode]) {
		const profile: Record<string, string> = {};
		applyProfile(fields, config[section], `kit.config.ts.${section}`, profile);
		const legacy = profile.KIT_KEYCLOAK_ENABLED;
		if (legacy !== undefined) {
			profile.KIT_SSO_ENABLED ??= legacy;
			delete profile.KIT_KEYCLOAK_ENABLED;
		}
		Object.assign(env, profile);
	}
	return env;
}
