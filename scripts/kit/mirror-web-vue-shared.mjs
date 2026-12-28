#!/usr/bin/env node
/**
 * 把 apps/web 中与框架无关的模块和静态资产镜像到 apps/web-vue。
 * 单一事实来源是 React 版；代码不得包含 JSX 或 React 导入。
 * 用法：node scripts/kit/mirror-web-vue-shared.mjs [--check]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const sourceRoot = join(root, "apps/web");
const targetRoot = join(root, "apps/web-vue");
const check = process.argv.includes("--check");

const files = [
	"public/brand/favicon.png",
	"src/lib/backend.ts",
	"src/lib/chat-backend.ts",
	"src/lib/kit.ts",
	"src/lib/branding.ts",
	"src/lib/browser-notifications.ts",
	"src/lib/host.ts",
	"src/lib/local-tools.ts",
	"src/lib/process-display.ts",
	"src/lib/beijing-time.ts",
	"src/lib/format-token-count.ts",
	"src/lib/refresh-on-focus.ts",
	"src/lib/session-artifacts.ts",
	"src/lib/session-view.ts",
	"src/i18n/server-error.ts",
	"src/features/auth/browser-session.ts",
	"src/features/auth/desktop-session.ts",
	"src/features/auth/confidential-keycloak-session.ts",
	"src/features/auth/keycloak-session.ts",
	"src/features/auth/registration.ts",
];

const differences = [];
for (const file of files) {
	const source = readFileSync(join(sourceRoot, file));
	const targetPath = join(targetRoot, file);
	if (!existsSync(targetPath)) {
		differences.push(`${file}: 缺失`);
		if (!check) {
			mkdirSync(dirname(targetPath), { recursive: true });
			writeFileSync(targetPath, source);
		}
		continue;
	}
	if (!readFileSync(targetPath).equals(source)) {
		differences.push(`${file}: 与 apps/web 不一致`);
		if (!check) writeFileSync(targetPath, source);
	}
}

if (check) {
	if (differences.length) {
		console.error(`✕ web-vue 共享文件漂移：\n- ${differences.join("\n- ")}`);
		console.error("运行 pnpm gen:web-vue-shared 重新生成。");
		process.exit(1);
	}
	console.log(`✓ web-vue 共享文件一致（${files.length} 个文件）`);
} else {
	console.log(`已同步 ${files.length} 个文件到 apps/web-vue`);
}
