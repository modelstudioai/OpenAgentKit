/**
 * 桌面 Release 的版本、服务器地址和 GitHub Release 上传。
 * 版本规则对齐 bailian-cli 的 publish-stable / publish-channel：
 * stable 使用已合并的 apps/desktop/package.json；channel 现算且不写回 git。
 * channel 版本带上 channel 名，不同 channel 不会打进同一个 Release。
 * 这些环境变量只在 GitHub Actions 和测试里读取，不参与 Turbo 缓存。
 */
// biome-ignore-all lint/suspicious/noUndeclaredEnvVars: 发布脚本不参与 Turbo 任务缓存。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	createReadStream,
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

export const PRODUCT_NAME = "OpenAgentKit";
const RESERVED_CHANNELS = new Set(["latest", "manifest", "beta", "alpha", "next", "rc", "canary", "dev"]);
const CHANNEL_FORMAT = /^[a-z][a-z0-9-]{1,30}$/;
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;
const CHANNEL_VERSION = /^0\.0\.0-beta-[a-z][a-z0-9-]{1,30}-[0-9a-f]{7}-\d{12}$/;

export function repoRoot() {
	return process.env.DESKTOP_RELEASE_ROOT ?? dirname(dirname(fileURLToPath(import.meta.url)));
}

export function assertPublicBaseUrl(value, development = false) {
	if (typeof value !== "string" || value.trim() === "") throw new Error("KIT_DESKTOP_SERVER_URL 不能为空");
	if (/[\r\n]/.test(value)) throw new Error("KIT_DESKTOP_SERVER_URL 不能换行");
	let url;
	try {
		url = new URL(value.trim());
	} catch {
		throw new Error("KIT_DESKTOP_SERVER_URL 必须是绝对 URL");
	}
	if (url.protocol !== "https:" && !(development && url.protocol === "http:")) {
		throw new Error("KIT_DESKTOP_SERVER_URL 生产环境必须是 HTTPS 员工站点");
	}
	if (!/^https?:\/\/[^/\\]/i.test(value.trim()) || /[\\\t ]/.test(value.trim()))
		throw new Error("KIT_DESKTOP_SERVER_URL 必须是规范的绝对 URL");
	if (url.username || url.password || /^https?:\/\/[^/]*@/i.test(value.trim()))
		throw new Error("KIT_DESKTOP_SERVER_URL 不能包含账号或密码");
	if (/[?#]/.test(value)) throw new Error("KIT_DESKTOP_SERVER_URL 不能包含查询参数或片段");
	return url.toString().replace(/\/+$/, "");
}

export function publicBaseUrlFromEnvFile(text) {
	const parsed = parseEnv(text);
	return assertPublicBaseUrl(parsed.KIT_DESKTOP_SERVER_URL);
}

function readModeEnv(root, filename) {
	const path = join(root, filename);
	if (!existsSync(path)) return null;
	return parseEnv(readFileSync(path, "utf8"));
}

function invalidPublicBaseUrl(source, error) {
	const detail = error instanceof Error ? error.message : String(error);
	return new Error(`${source}的 KIT_DESKTOP_SERVER_URL 无效。${detail}`, { cause: error });
}

function desktopServerUrl(value, source, development = false) {
	try {
		return assertPublicBaseUrl(value, development);
	} catch (error) {
		throw invalidPublicBaseUrl(source, error);
	}
}

/** 开发可经 Vite 代理访问本机 API。生产文件不存在时才接受 CI 注入的员工站点。 */
export function resolveDesktopPublicBaseUrl(mode, env = process.env, root = repoRoot()) {
	if (mode === "development") {
		const parsed = readModeEnv(root, ".env.development") ?? {};
		return parsed.KIT_DESKTOP_SERVER_URL?.trim()
			? desktopServerUrl(parsed.KIT_DESKTOP_SERVER_URL, "仓库根 .env.development", true)
			: "";
	}
	if (mode !== "production") throw new Error(`桌面壳只读取 development 或 production，当前是 ${mode}`);
	const parsed = readModeEnv(root, ".env.production");
	if (parsed) return desktopServerUrl(parsed.KIT_DESKTOP_SERVER_URL, "仓库根 .env.production");
	return desktopServerUrl(env.KIT_DESKTOP_SERVER_URL, "环境变量");
}

export function assertChannel(channel) {
	if (!channel || typeof channel !== "string") throw new Error("channel 不能为空");
	if (!CHANNEL_FORMAT.test(channel)) {
		throw new Error("channel 必须以小写字母开头，只含小写字母、数字、短横线，长度 2 到 31");
	}
	if (RESERVED_CHANNELS.has(channel)) throw new Error(`channel「${channel}」是保留名`);
}

export function assertStableVersion(version) {
	if (!STABLE_VERSION.test(version ?? "")) throw new Error(`正式版版本号必须是 x.y.z，当前是 ${version}`);
}

export function assertArtifactVersion(version) {
	if (STABLE_VERSION.test(version ?? "") || CHANNEL_VERSION.test(version ?? "")) return;
	throw new Error(`无法写入安装包的版本号：${version}`);
}

export function channelVersion(channel, sha7, stamp) {
	assertChannel(channel);
	if (!/^[0-9a-f]{7}$/.test(sha7 ?? "")) throw new Error("提交哈希必须是 7 位小写十六进制");
	if (!/^\d{12}$/.test(stamp ?? "")) throw new Error("时间戳必须是 UTC YYYYMMDDHHMM");
	return `0.0.0-beta-${channel}-${sha7}-${stamp}`;
}

export function installerNames(version) {
	assertArtifactVersion(version);
	return [
		`${PRODUCT_NAME}-${version}-mac-x64.dmg`,
		`${PRODUCT_NAME}-${version}-mac-arm64.dmg`,
		`${PRODUCT_NAME}-${version}-win-x64.exe`,
	];
}

export function releaseNotes({ mode, channel }) {
	const unsigned = "安装包未签名。";
	const installationNote = mode === "channel" ? `Channel \`${channel}\`。${unsigned}` : unsigned;
	return [
		installationNote,
		"本版桌面壳使用桌面桥 v2，请与支持主窗密码登录和企业模态认证的员工页面配套部署。",
		"本地工具默认关闭。请在支持该功能的员工页面选择工作区，再按会话授权。",
		"首次企业认证完成后，如需选择，子窗关闭并由主窗提供「直接进入」或「关联已有账号」。直接进入创建独立账号，后续无法合并。请同步升级桌面壳、员工站点及 Kit Server。",
		"企业登录窗口右上角的「×」可在页面加载时取消登录。按 Esc 可直接取消，按 F6 可在关闭按钮和登录页之间切换。会话过期后若取消登录，工作区仍保持锁定。",
		"### 关闭 SSO 前升级客户端",
		"只接受 `auth.mode=oidc` 的旧版 React Web / H5 和 Vue 体验页，以及内置这类 React 产物的 Windows 与 macOS 桌面包，在服务端关闭 SSO 后会在登录页初始化时报错。",
		"升级期间保持 SSO 开启。先升级体验页并安装新版桌面包，确认客户端支持 `auth.mode=member` 后，再设置 `KIT_SSO_ENABLED=false` 并重启 Kit Server。",
	].join("\n\n");
}

export const CHECKSUM_FILE = "SHA256SUMS";

/** 正式版完成条件包含安装包和校验文件。只缺校验文件时同版本补齐。 */
export function decideUpload({ mode, remoteAssets, expected }) {
	const required = [...expected, CHECKSUM_FILE];
	const published = Array.isArray(remoteAssets) && required.every((name) => remoteAssets.includes(name));
	if (mode === "stable" && published) return { action: "fail" };
	if (Array.isArray(remoteAssets)) return { action: "upload" };
	return { action: "create" };
}

const COMMIT_SHA = /^[0-9a-f]{40}$/;

/** 复用正式版 tag 前，远端必须指向本次构建的完整提交。空字符串表示 tag 还不存在。 */
export function decideStableTag(head, remote) {
	if (!COMMIT_SHA.test(head ?? "")) throw new Error("本次构建提交必须是 40 位完整 SHA");
	if (remote == null || remote === "") return "create";
	if (!COMMIT_SHA.test(remote)) throw new Error("远端 tag 必须指向 40 位完整 SHA");
	if (remote !== head) throw new Error(`tag 指向 ${remote}，本次构建是 ${head}。请加大版本号后再发布。`);
	return "reuse";
}

export function versionFromTag(tag) {
	if (!tag?.startsWith("v")) throw new Error(`tag 必须以 v 开头：${tag}`);
	return tag.slice(1);
}

function fail(message) {
	process.stderr.write(`${message}\n`);
	process.exitCode = 1;
}

function git(args, { cwd = repoRoot(), encoding = "utf8" } = {}) {
	return spawnSync("git", args, { cwd, encoding });
}

function requireGit(result, message) {
	if (result.error) throw new Error(`${message}：${result.error.message}`);
	if (result.status !== 0) throw new Error(message);
	return result;
}

function setOutput(key, value) {
	const line = `${key}=${value}\n`;
	if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, line);
	process.stdout.write(line);
}

function readDesktopVersion() {
	const path = join(repoRoot(), "apps/desktop/package.json");
	const json = JSON.parse(readFileSync(path, "utf8"));
	return json.version;
}

function assertReleaseCheckout() {
	if (!process.env.GITHUB_ACTIONS) return;
	if (process.env.RELEASE_MODE === "stable" && process.env.GITHUB_REF_NAME !== "main") {
		throw new Error(`stable 只能从 main 发布，当前是 ${process.env.GITHUB_REF_NAME}`);
	}
	const status = requireGit(git(["status", "--porcelain"]), "无法检查工作区");
	if (status.stdout.trim() !== "") throw new Error("工作区不干净，不能发布");
}

function remoteTagCommit(tag) {
	const result = requireGit(git(["ls-remote", "origin", `refs/tags/${tag}`]), `无法查询远端 tag ${tag}`);
	const lines = result.stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	const peeled = lines.find((line) => line.endsWith(`refs/tags/${tag}^{}`));
	const lightweight = lines.find((line) => line.endsWith(`refs/tags/${tag}`));
	return (peeled ?? lightweight)?.split(/\s+/)[0] ?? "";
}

function pushStableTag(tag) {
	if (!process.env.GITHUB_ACTIONS) throw new Error("tag 只在 GitHub Actions 上推送");
	const head = requireGit(git(["rev-parse", "HEAD"]), "无法读取本次构建提交").stdout.trim();
	if (decideStableTag(head, remoteTagCommit(tag)) === "reuse") {
		process.stdout.write(`tag ${tag} 已指向本次提交，跳过推送\n`);
		return;
	}
	requireGit(git(["tag", tag]), `无法创建 tag ${tag}`);
	requireGit(git(["push", "origin", `refs/tags/${tag}`]), `无法推送 tag ${tag}`);
}

function utcStamp() {
	const result = spawnSync("date", ["-u", "+%Y%m%d%H%M"], { encoding: "utf8" });
	requireGit(result, "无法读取 UTC 时间");
	return result.stdout.trim();
}

function headSha7() {
	const result = requireGit(git(["rev-parse", "--short=7", "HEAD"]), "无法读取提交哈希");
	return result.stdout.trim();
}

function prepare() {
	assertReleaseCheckout();
	const mode = process.env.RELEASE_MODE;
	const publicBaseUrl = desktopServerUrl(process.env.KIT_DESKTOP_SERVER_URL, "环境变量");
	let version;
	if (mode === "stable") {
		version = readDesktopVersion();
		assertStableVersion(version);
		const tag = `v${version}`;
		if (process.argv.includes("--push-tag")) pushStableTag(tag);
		setOutput("version", version);
		setOutput("tag", tag);
		setOutput("desktop_server_url", publicBaseUrl);
		return;
	}
	if (mode === "channel") {
		version = channelVersion(process.env.RELEASE_CHANNEL, headSha7(), utcStamp());
		setOutput("version", version);
		setOutput("tag", `v${version}`);
		setOutput("desktop_server_url", publicBaseUrl);
		return;
	}
	throw new Error("RELEASE_MODE 必须是 stable 或 channel");
}

function applyVersion() {
	const version = process.env.RELEASE_VERSION;
	assertArtifactVersion(version);
	const path = join(repoRoot(), "apps/desktop/package.json");
	const text = readFileSync(path, "utf8");
	const next = text.replace(/"version"\s*:\s*"[^"]+"/, `"version": "${version}"`);
	if (next === text) throw new Error("apps/desktop/package.json 缺少 version");
	writeFileSync(path, next);
	process.stdout.write(`version ${version}\n`);
}

function sha256(path) {
	return new Promise((done, reject) => {
		const hash = createHash("sha256");
		createReadStream(path)
			.on("data", (chunk) => hash.update(chunk))
			.on("error", reject)
			.on("end", () => done(hash.digest("hex")));
	});
}

function releaseAssets(tag) {
	const result = spawnSync("gh", ["release", "view", tag, "--json", "assets", "--jq", ".assets[].name"], {
		encoding: "utf8",
	});
	if (result.status !== 0) return null;
	return result.stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

function gh(args) {
	const result = spawnSync("gh", args, { stdio: "inherit" });
	if (result.status !== 0) throw new Error(`gh ${args.join(" ")} 失败`);
}

async function upload() {
	const mode = process.env.RELEASE_MODE;
	if (mode !== "stable" && mode !== "channel") throw new Error("RELEASE_MODE 必须是 stable 或 channel");
	const tag = process.env.TAG;
	const version = versionFromTag(tag);
	assertArtifactVersion(version);
	const dir = resolve(process.env.DIST_DIR ?? "dist-desktop");
	const expected = installerNames(version);
	const present = readdirSync(dir).filter((name) => {
		try {
			return statSync(join(dir, name)).isFile();
		} catch {
			return false;
		}
	});
	const missing = expected.filter((name) => !present.includes(name));
	if (missing.length > 0) throw new Error(`缺少安装包：${missing.join(", ")}`);
	const lines = [];
	for (const name of expected) lines.push(`${await sha256(join(dir, name))}  ${name}`);
	const sums = join(dir, "SHA256SUMS");
	writeFileSync(sums, `${lines.join("\n")}\n`);
	const assets = [...expected.map((name) => join(dir, name)), sums];
	const decision = decideUpload({ mode, remoteAssets: releaseAssets(tag), expected });
	if (decision.action === "fail") {
		throw new Error(
			`版本 ${version} 的安装包和 ${CHECKSUM_FILE} 已经齐了。先加大 apps/desktop/package.json 的版本号再发。`,
		);
	}
	if (decision.action === "upload") {
		gh(["release", "upload", tag, "--clobber", ...assets]);
		return;
	}
	const args = [
		"release",
		"create",
		tag,
		...assets,
		"--title",
		tag,
		"--notes",
		releaseNotes({ mode, channel: process.env.RELEASE_CHANNEL }),
	];
	if (mode === "stable") args.push("--verify-tag");
	else args.push("--prerelease", "--target", process.env.GITHUB_SHA ?? "HEAD");
	gh(args);
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
	const command = process.argv[2];
	const run =
		command === "upload" ? upload : command === "prepare" ? prepare : command === "apply-version" ? applyVersion : null;
	if (!run) {
		fail("用法：desktop-release.mjs prepare|apply-version|upload");
	} else {
		Promise.resolve()
			.then(run)
			.catch((error) => fail(error instanceof Error ? error.message : String(error)));
	}
}
