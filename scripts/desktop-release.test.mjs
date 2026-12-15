import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	assertChannel,
	assertPublicBaseUrl,
	assertStableVersion,
	CHECKSUM_FILE,
	channelVersion,
	decideStableTag,
	decideUpload,
	installerNames,
	publicBaseUrlFromEnvFile,
	releaseNotes,
	resolveDesktopPublicBaseUrl,
} from "./desktop-release.mjs";

test("生产必须固定员工 HTTPS 站点，禁止凭据、查询参数和空片段", () => {
	assert.equal(assertPublicBaseUrl("https://kit.example.com/"), "https://kit.example.com");
	assert.equal(assertPublicBaseUrl("https://kit.example.com/prefix/"), "https://kit.example.com/prefix");
	for (const bad of [
		"http://127.0.0.1:8787",
		"ftp://kit.example.com",
		"https://kit.example.com?",
		"https://kit.example.com/#",
		"https:kit.example.com",
		"https://@kit.example.com",
	])
		assert.throws(() => assertPublicBaseUrl(bad), /KIT_DESKTOP_SERVER_URL/);
	assert.throws(() => assertPublicBaseUrl(""), /不能为空/);
	assert.throws(() => assertPublicBaseUrl("https://user:secret@kit.example.com"), /账号或密码/);
	assert.throws(() => assertPublicBaseUrl("https://kit.example.com/path?api=1"), /查询参数/);
	assert.throws(() => assertPublicBaseUrl("/relative"), /绝对 URL/);
});

test("从 env 文件读回 KIT_DESKTOP_SERVER_URL", () => {
	const url = publicBaseUrlFromEnvFile("# comment\nKIT_DESKTOP_SERVER_URL=https://kit.example.com\n");
	assert.equal(url, "https://kit.example.com");
	assert.throws(() => publicBaseUrlFromEnvFile("OTHER=1\n"), /不能为空/);
});

test("channel 名字与 bailian-cli 的保留名一致", () => {
	assert.doesNotThrow(() => assertChannel("preview"));
	assert.throws(() => assertChannel("beta"), /保留名/);
	assert.throws(() => assertChannel("Preview"), /小写字母/);
	assert.throws(() => assertChannel("a"), /长度/);
});

test("stable 版本来自 x.y.z，不同 channel 在同一分钟得到不同版本", () => {
	assert.doesNotThrow(() => assertStableVersion("1.4.0"));
	assert.throws(() => assertStableVersion("1.4.0-beta.1"), /x\.y\.z/);
	const preview = channelVersion("preview", "a1b2c3d", "202612010805");
	const nightly = channelVersion("nightly", "a1b2c3d", "202612010805");
	assert.equal(preview, "0.0.0-beta-preview-a1b2c3d-202612010805");
	assert.equal(nightly, "0.0.0-beta-nightly-a1b2c3d-202612010805");
	assert.notEqual(preview, nightly);
	assert.equal(channelVersion("pre-view", "a1b2c3d", "202612010805"), "0.0.0-beta-pre-view-a1b2c3d-202612010805");
	assert.equal(installerNames(preview)[0], "OpenAgentKit-0.0.0-beta-preview-a1b2c3d-202612010805-mac-x64.dmg");
	assert.throws(() => channelVersion("preview", "A1B2C3D", "202612010805"), /哈希/);
	assert.throws(() => channelVersion("beta", "a1b2c3d", "202612010805"), /保留名/);
});

test("安装包文件名覆盖 Windows exe 和两份 Mac dmg", () => {
	assert.deepEqual(installerNames("1.4.0"), [
		"OpenAgentKit-1.4.0-mac-x64.dmg",
		"OpenAgentKit-1.4.0-mac-arm64.dmg",
		"OpenAgentKit-1.4.0-win-x64.exe",
	]);
	const yml = readFileSync(new URL("../apps/desktop/electron-builder.yml", import.meta.url), "utf8");
	assert.match(yml, /\$\{productName\}-\$\{version\}-mac-\$\{arch\}\.\$\{ext\}/);
	assert.match(yml, /\$\{productName\}-\$\{version\}-win-\$\{arch\}\.\$\{ext\}/);
	assert.match(yml, /^ {2}identity: null$/m);
	assert.doesNotMatch(yml, /^linux:/m);
	assert.doesNotMatch(yml, /web\/dist|extraResources/);
	const workflow = readFileSync(new URL("../.github/workflows/publish.yml", import.meta.url), "utf8");
	assert.doesNotMatch(workflow, /web-dist|needs\.web|apps\/web\/dist/);
	assert.match(workflow, /apps\/desktop\/out/);
	assert.match(yml, /^ {2}title: OpenAgentKit$/m);
	assert.match(yml, /^icon: assets\/icon\.png$/m);
	assert.match(yml, /background: assets\/dmg-background\.png/);
	const icon = readFileSync(new URL("../apps/desktop/assets/icon.png", import.meta.url));
	const iconSize = pngSize(icon);
	assert.equal(iconSize.width, iconSize.height);
	assert.ok(iconSize.width >= 1024);
	assert.match(yml, /path: assets\/open-privacy-settings\.inetloc/);
	assert.match(yml, /name: 应用程序/);
	assert.match(yml, /name: 隐私与安全性\.inetloc/);
	const settingsLink = readFileSync(
		new URL("../apps/desktop/assets/open-privacy-settings.inetloc", import.meta.url),
		"utf8",
	);
	assert.doesNotMatch(settingsLink, /\/Applications\/OpenAgentKit\.app/);
	assert.match(settingsLink, /x-apple\.systempreferences:com\.apple\.settings\.PrivacySecurity\.extension\?Security/);
	assert.doesNotMatch(settingsLink, /xattr|spctl|bin\/bash/);
	const backgroundSource = readFileSync(
		new URL("../apps/desktop/assets/render-dmg-background.swift", import.meta.url),
		"utf8",
	);
	assert.match(backgroundSource, /拖进「应用程序」后首次打开。再到「系统设置」的「隐私与安全性」授权打开。/);
	assert.doesNotMatch(backgroundSource, /允许打开|打开设置|点「完成」|点两次|仍要打开/);
	const background = readFileSync(new URL("../apps/desktop/assets/dmg-background.png", import.meta.url));
	const retina = readFileSync(new URL("../apps/desktop/assets/dmg-background@2x.png", import.meta.url));
	assert.deepEqual(pngSize(background), { width: 960, height: 540 });
	assert.deepEqual(pngSize(retina), { width: 1920, height: 1080 });
});

function pngSize(buffer) {
	assert.equal(buffer.toString("ascii", 1, 4), "PNG");
	return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test("stable 与 channel 的 Release 说明都写明未签名及关闭 SSO 的升级顺序", () => {
	const stable = releaseNotes({ mode: "stable" });
	const preview = releaseNotes({ mode: "channel", channel: "preview" });
	assert.match(stable, /^安装包未签名。/);
	assert.match(preview, /^Channel `preview`。安装包未签名。/);
	for (const notes of [stable, preview]) {
		assert.match(notes, /`auth\.mode=oidc`.*Windows 与 macOS 桌面包/);
		assert.match(notes, /先升级体验页并安装新版桌面包.*再设置 `KIT_SSO_ENABLED=false`/);
	}
});

test("正式版要等安装包和 SHA256SUMS 都在才升版本，只缺校验文件可以补齐", () => {
	const expected = installerNames("1.4.0");
	const complete = [...expected, CHECKSUM_FILE];
	assert.equal(decideUpload({ mode: "stable", remoteAssets: complete, expected }).action, "fail");
	assert.equal(decideUpload({ mode: "stable", remoteAssets: expected, expected }).action, "upload");
	assert.equal(decideUpload({ mode: "stable", remoteAssets: [expected[0]], expected }).action, "upload");
	assert.equal(decideUpload({ mode: "stable", remoteAssets: null, expected }).action, "create");
	assert.equal(decideUpload({ mode: "channel", remoteAssets: complete, expected }).action, "upload");
});

test("正式版 tag 只在指向同一完整提交时复用", () => {
	const head = "a".repeat(40);
	const other = "b".repeat(40);
	assert.equal(decideStableTag(head, ""), "create");
	assert.equal(decideStableTag(head, head), "reuse");
	assert.throws(() => decideStableTag(head, other), /加大版本号/);
	assert.throws(() => decideStableTag("abc", ""), /完整 SHA/);
	assert.throws(() => decideStableTag(head, "abc"), /完整 SHA/);
});

test("开发读仓库根 .env.development，地址为空时使用同源 Vite 代理", () => {
	const root = mkdtempSync(join(tmpdir(), "kit-desktop-dev-env-"));
	writeFileSync(
		join(root, ".env.development"),
		"PORT=8790\nKIT_PUBLIC_BASE_URL=https://public.example.com\nADMIN_TOKEN=secret\n",
	);
	writeFileSync(join(root, ".env.production"), "KIT_DESKTOP_SERVER_URL=https://prod.example.com\n");
	assert.equal(
		resolveDesktopPublicBaseUrl("development", { KIT_DESKTOP_SERVER_URL: "https://shell.example.com" }, root),
		"",
	);
	writeFileSync(join(root, ".env.development"), "KIT_DESKTOP_SERVER_URL=http://127.0.0.1:8787/kit/\n");
	assert.equal(resolveDesktopPublicBaseUrl("development", {}, root), "http://127.0.0.1:8787/kit");
	assert.equal(resolveDesktopPublicBaseUrl("development", {}, join(root, "missing")), "");
	writeFileSync(join(root, ".env.development"), "KIT_DESKTOP_SERVER_URL=http://127.0.0.1:8787/kit?x=1\n");
	assert.throws(() => resolveDesktopPublicBaseUrl("development", {}, root), /查询参数/);
	rmSync(root, { recursive: true, force: true });
});

test("打安装包只读仓库根 .env.production，文件存在时不用环境变量", () => {
	const root = mkdtempSync(join(tmpdir(), "kit-desktop-prod-env-"));
	writeFileSync(join(root, ".env.development"), "KIT_DESKTOP_SERVER_URL=http://127.0.0.1:8787\n");
	writeFileSync(join(root, ".env.production"), "KIT_DESKTOP_SERVER_URL=https://kit.example.com/\nADMIN_TOKEN=secret\n");
	const shell = { KIT_DESKTOP_SERVER_URL: "https://other.example.com" };
	assert.equal(resolveDesktopPublicBaseUrl("production", shell, root), "https://kit.example.com");
	writeFileSync(join(root, ".env.production"), "KIT_PUBLIC_BASE_URL=https://public.example.com\n");
	assert.throws(() => resolveDesktopPublicBaseUrl("production", shell, root), /不能为空/);
	writeFileSync(join(root, ".env.production"), "ADMIN_TOKEN=secret\n");
	assert.throws(() => resolveDesktopPublicBaseUrl("production", shell, root), /不能为空/);
	rmSync(join(root, ".env.production"));
	assert.equal(resolveDesktopPublicBaseUrl("production", shell, root), "https://other.example.com");
	assert.throws(() => resolveDesktopPublicBaseUrl("production", {}, root), /不能为空/);
	rmSync(root, { recursive: true, force: true });
});

test("apply-version 只替换桌面包的 version", () => {
	const root = mkdtempSync(join(tmpdir(), "kit-desktop-version-"));
	mkdirSync(join(root, "apps/desktop"), { recursive: true });
	const pkg = join(root, "apps/desktop/package.json");
	writeFileSync(pkg, '{\n  "name": "desktop",\n  "version": "0.1.0"\n}\n');
	const result = spawnSync(
		process.execPath,
		[new URL("./desktop-release.mjs", import.meta.url).pathname, "apply-version"],
		{
			env: { ...process.env, DESKTOP_RELEASE_ROOT: root, RELEASE_VERSION: "0.0.0-beta-preview-a1b2c3d-202612010805" },
			encoding: "utf8",
		},
	);
	assert.equal(result.status, 0, result.stderr);
	assert.match(readFileSync(pkg, "utf8"), /"version": "0.0.0-beta-preview-a1b2c3d-202612010805"/);
	rmSync(root, { recursive: true, force: true });
});
