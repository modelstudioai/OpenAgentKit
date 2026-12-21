/**
 * 启动时解析可选的 Kit 配置和一个模式文件。旧 `.env` 只在开发命令缺文件时原样复制一次。
 * 使用 node:util.parseEnv，不把解析结果写回调用方的对象，避免空字符串清掉 shell 中已有的值。
 */
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseEnv } from "node:util";

const MODES = ["development", "production"];
const BAILIAN_ADDRESS_KEYS = ["BAILIAN_BASE_URL", "BAILIAN_WORKSPACE_ID"];
const PLACEHOLDER_ADMIN_TOKEN = "change-me";
const require = createRequire(import.meta.url);
const DEFAULT_KIT_CONFIG = `import type { KitConfig } from "./scripts/kit-config.ts";

export default {
	defaults: {
		provider: { gateway: "auto" },
		auth: { sso: { enabled: true } },
		server: { port: 8787 },
		web: { devPort: 5173 },
		storage: { driver: "sqlite" },
	},
	development: {},
	production: {},
} satisfies KitConfig;
`;

/** 用解析结果检查往返，避免 #、空格或引号改变凭据内容。 */
export function encodeEnvValue(value) {
	return [value, `'${value}'`, `"${value}"`, `\`${value}\``].find(
		(candidate) => parseEnv(`VALUE=${candidate}`).VALUE === value,
	);
}

export function requestedKitEnv(env = process.env) {
	return env.KIT_ENV?.trim() || "";
}

export function readSsoSetting(env) {
	return env.KIT_SSO_ENABLED?.trim() || env.KIT_KEYCLOAK_ENABLED?.trim();
}

export function resolveMode(defaultMode, env = process.env) {
	const requested = requestedKitEnv(env) || defaultMode;
	if (!MODES.includes(requested)) {
		throw new Error(`KIT_ENV 只接受 development 或 production，当前为 ${requested}。`);
	}
	return requested;
}

export function loadKitConfigEnv(root, mode) {
	const filename = path.resolve(root, "kit.config.ts");
	if (!existsSync(filename)) return {};
	// 只有使用项目配置才加载 TypeScript，允许启动器先检查 Node 版本。
	const { kitConfigEnv } = require("./kit-config.ts");
	return kitConfigEnv(require(filename).default, mode);
}

/**
 * 先写同目录临时文件，再链接到目标名。链接是原子的，且目标已存在时失败。
 * 写到一半被打断时目标路径仍不存在，下次会重新发布。
 */
export function publishNewFile(destination, contents, mode = 0o600) {
	const temporary = `${destination}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	try {
		writeFileSync(temporary, contents, { mode });
		try {
			linkSync(temporary, destination);
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
			return false;
		}
		return true;
	} finally {
		rmSync(temporary, { force: true });
	}
}

export function ensureKitConfig(root) {
	const filename = path.join(root, "kit.config.ts");
	if (!existsSync(filename) && publishNewFile(filename, DEFAULT_KIT_CONFIG, 0o644)) {
		console.log("[env] 已生成 kit.config.ts。");
	}
}

/** 缺哪个模式文件就复制哪个；已存在的文件保持原字节，不合并、不覆盖、不删除 `.env`。 */
export function migrateLegacyEnv(root) {
	const missing = MODES.map((mode) => `.env.${mode}`).filter((name) => !existsSync(path.join(root, name)));
	if (missing.length === 0) return [];
	const source = path.join(root, ".env");
	if (!existsSync(source)) return [];
	const bytes = readFileSync(source);
	const created = [];
	for (const name of missing) {
		if (publishNewFile(path.join(root, name), bytes)) created.push(name);
	}
	return created;
}

function applyLocalEnv(base, local) {
	const env = { ...base };
	const overridden = [];
	const hasLocalBailianAddress = BAILIAN_ADDRESS_KEYS.some((key) => local[key]?.trim());
	for (const [key, value] of Object.entries(local)) {
		if (!value && !(hasLocalBailianAddress && BAILIAN_ADDRESS_KEYS.includes(key))) continue;
		if (key in env && env[key] !== value) overridden.push(key);
		env[key] = value;
	}
	return { env, overridden };
}

function resolveRepoPaths(root, env, pathApi) {
	// 相对路径只相对仓库根解析一次。未设置时用仓库根 .data，避免换到 apps/server 后数据落到包目录。
	const dataDir = env.KIT_DATA_DIR?.trim();
	if (!dataDir) env.KIT_DATA_DIR = pathApi.join(root, ".data");
	else if (!pathApi.isAbsolute(dataDir)) env.KIT_DATA_DIR = pathApi.join(root, dataDir);
	const webRoot = env.KIT_WEB_ROOT?.trim();
	if (webRoot && !pathApi.isAbsolute(webRoot)) env.KIT_WEB_ROOT = pathApi.join(root, webRoot);
	if (env.KIT_EVAL_WORKSPACES) {
		env.KIT_EVAL_WORKSPACES = env.KIT_EVAL_WORKSPACES.split(",")
			.map((segment) => segment.trim())
			.filter(Boolean)
			.map((segment) => (pathApi.isAbsolute(segment) ? segment : pathApi.join(root, segment)))
			.join(",");
	}
}

export function assertProductionAdminToken(env) {
	if (env.ADMIN_TOKEN?.trim() === PLACEHOLDER_ADMIN_TOKEN) {
		throw new Error(
			"生产环境不能使用占位管理员令牌 change-me。请移除 ADMIN_TOKEN，使用管理员 Cookie 或独立的 KIT_MACHINE_TOKENS。",
		);
	}
}

export function loadLocalEnv({
	root,
	defaultMode,
	env: source = process.env,
	log = console.log,
	migrate = true,
	pathApi = path,
}) {
	const mode = resolveMode(defaultMode, source);
	const project = loadKitConfigEnv(root, mode);
	const created = migrate ? migrateLegacyEnv(root) : [];
	const filename = `.env.${mode}`;
	const file = path.join(root, filename);
	const present = existsSync(file);
	const local = present ? parseEnv(readFileSync(file, "utf8")) : {};
	// 模式由启动器选定。文件里的 KIT_ENV 不参与覆盖，避免子进程和实际读取的文件不一致。
	delete local.KIT_ENV;
	// 项目字段只接受非空的模式文件和平台覆盖。
	const projectDefaults = Object.entries(project);
	for (const [key] of projectDefaults) {
		if (!local[key]?.trim()) delete local[key];
	}
	const { env, overridden } = applyLocalEnv(source, local);
	for (const [key, value] of projectDefaults) {
		if (!env[key]?.trim()) env[key] = value;
	}
	// 按来源选开关，避免项目默认值盖掉旧 env 中的开关，或 shell 新键盖掉模式文件的旧键。
	const sso = readSsoSetting(local) || readSsoSetting(source) || project.KIT_SSO_ENABLED;
	if (sso) env.KIT_SSO_ENABLED = sso;
	resolveRepoPaths(root, env, pathApi);
	// 子进程靠这个值区分开发与生产。文件里的同名项不能改掉本次已经选定的模式。
	env.KIT_ENV = mode;
	env.KIT_ENV_LOADED = "1";
	if (created.length) log(`[env] 已从 .env 复制到 ${created.join("、")}。`);
	if (overridden.length) log(`[env] ${filename} 覆盖了 shell 同名变量：${overridden.join(", ")}`);
	return { env, mode, created, overridden, filename: present ? filename : null };
}

/** 仓库内直接生产入口：固定 production，不复制旧文件。测试用 KIT_ENV_FILE=off 跳过。 */
export function loadProductionEnv({ root, env: source, log = console.log, pathApi = path }) {
	if (source.KIT_ENV_FILE === "off" || source.KIT_ENV_LOADED === "1") {
		return { env: source, skipped: true, filename: null, mode: "production", created: [], overridden: [] };
	}
	const loaded = loadLocalEnv({
		root,
		defaultMode: "production",
		env: { ...source, KIT_ENV: "production" },
		log,
		migrate: false,
		pathApi,
	});
	assertProductionAdminToken(loaded.env);
	return { ...loaded, skipped: false };
}

/**
 * 一次性命令读取 Kit 配置及所选模式文件。不复制旧 .env，也不修改调用方对象。
 * 未设置 KIT_ENV 时读取 development。
 */
export function loadModeFile({ root, env: source = process.env, log = () => {} } = {}) {
	const requested = source.KIT_ENV?.trim() || "development";
	return loadLocalEnv({
		root,
		defaultMode: "development",
		env: { ...source, KIT_ENV: requested },
		migrate: false,
		log,
	});
}

/**
 * 开发启动发现升级前包目录里的库，且本次会打开另一个目录时提示。不搬库。
 * 旧的包级 dev 以 apps/server 为当前目录，相对路径因此比现在少一层仓库根。
 */
export function warnLegacyDataDir(root, env, log = console.warn) {
	const current = env.KIT_DATA_DIR;
	if (!current) return false;
	const relative = path.relative(root, current);
	if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return false;
	const legacyDirectory = path.resolve(root, "apps/server", relative);
	if (path.resolve(legacyDirectory) === path.resolve(current)) return false;
	const legacyDatabase = path.join(legacyDirectory, "kit.sqlite");
	if (!existsSync(legacyDatabase)) return false;
	log(
		`[env] 发现旧数据库 ${legacyDatabase}。本次将使用 ${current}。要沿用旧库，请把 KIT_DATA_DIR 设为 ${path.relative(root, legacyDirectory)} 后重新启动。`,
	);
	return true;
}
