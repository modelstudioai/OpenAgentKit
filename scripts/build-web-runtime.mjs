/** 构建 bl managed-agent pa 使用的单平台运行包。 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	createReadStream,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = process.argv[2] ?? JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const targets = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"];
const target = `${process.platform}-${process.arch}`;
// biome-ignore lint/suspicious/noUndeclaredEnvVars: 由 pnpm 直接启动此脚本，变量不参与 Turbo 任务缓存。
const pnpm = process.env.npm_execpath;
if (!/^\d+\.\d+\.\d+$/.test(version) || !targets.includes(target) || !pnpm) {
	throw new Error("请在支持的平台使用 pnpm build:web-runtime [x.y.z]");
}
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
if (nodeMajor !== 24 || nodeMinor < 11) throw new Error("运行包需要 Node.js 24.11 或更新的 24.x 版本");

function run(command, args, cwd = root) {
	const result = spawnSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, COPYFILE_DISABLE: "1" } });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${basename(command)} 失败（${result.status ?? result.signal}）`);
}

function runPnpm(args, cwd) {
	run(process.execPath, [pnpm, ...args], cwd);
}

const outDir = join(root, ".scratch", "web-runtime");
mkdirSync(outDir, { recursive: true });
const temporary = mkdtempSync(join(outDir, "build-"));
try {
	runPnpm(["exec", "turbo", "run", "build", "--filter=@openagentpack/kit-server", "--filter=workstation"]);
	const pruned = join(temporary, "pruned");
	runPnpm(["exec", "turbo", "prune", "@openagentpack/kit-server", `--out-dir=${pruned}`]);
	// Hoisted 安装从裁剪后的锁文件收集产物，让归档无需依赖系统的链接权限。
	const store = spawnSync(process.execPath, [pnpm, "store", "path"], { cwd: root, encoding: "utf8" });
	if (store.status !== 0) throw new Error("无法读取 pnpm store 路径");
	runPnpm(
		[
			"install",
			"--prod",
			"--frozen-lockfile",
			"--ignore-scripts",
			"--offline",
			"--store-dir",
			dirname(store.stdout.trim()),
			"--config.node-linker=hoisted",
			"--config.package-import-method=copy",
		],
		pruned,
	);

	const stage = join(temporary, "stage");
	const workspacePackages = new Map([
		["packages/sdk", "@openagentkit/sdk"],
		["packages/eval", "@openagentpack/kit-eval"],
	]);
	const workspacePaths = new Set([...workspacePackages.keys()].map((path) => realpathSync(join(pruned, path))));
	function copyDependencies(source, destination) {
		if (!existsSync(source)) return;
		cpSync(source, destination, {
			recursive: true,
			filter(path) {
				if ([".bin", ".modules.yaml"].includes(basename(path))) return false;
				if (!lstatSync(path).isSymbolicLink()) return true;
				if (workspacePaths.has(realpathSync(path))) return false;
				throw new Error(`运行包依赖包含未打包的链接 ${path}`);
			},
		});
	}

	copyDependencies(join(pruned, "node_modules"), join(stage, "node_modules"));
	for (const [source, destination] of [
		["apps/server", join(stage, "apps", "server")],
		...[...workspacePackages].map(([path, name]) => [path, join(stage, "node_modules", name)]),
	]) {
		mkdirSync(destination, { recursive: true });
		cpSync(join(root, source, "package.json"), join(destination, "package.json"));
		cpSync(join(root, source, "dist"), join(destination, "dist"), {
			recursive: true,
			filter: (path) => !path.endsWith(".map"),
		});
		copyDependencies(join(pruned, source, "node_modules"), join(destination, "node_modules"));
	}
	cpSync(join(root, "apps", "workstation", "dist"), join(stage, "sites", "workstation"), {
		recursive: true,
		filter: (path) => !path.endsWith(".map"),
	});
	const nodeFile = process.platform === "win32" ? "node.exe" : "node";
	const nodeLicense = join(dirname(process.execPath), ...(process.platform === "win32" ? [] : [".."]), "LICENSE");
	mkdirSync(join(stage, "bin"));
	cpSync(process.execPath, join(stage, "bin", nodeFile));
	cpSync(nodeLicense, join(stage, "bin", "LICENSE"));
	for (const file of ["LICENSE", "NOTICE"]) cpSync(join(root, file), join(stage, file));
	writeFileSync(join(stage, "runtime.json"), `${JSON.stringify({ formatVersion: 3, version, target })}\n`);

	const filename = `openagentkit-web-${target}.tgz`;
	const archive = join(temporary, filename);
	run("tar", ["-czf", archive, "-C", stage, "."]);
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(archive)) hash.update(chunk);
	writeFileSync(`${archive}.sha256`, `${hash.digest("hex")}  ${filename}\n`);
	renameSync(archive, join(outDir, filename));
	renameSync(`${archive}.sha256`, join(outDir, `${filename}.sha256`));
	console.log(`[web-runtime] ${join(outDir, filename)}`);
} finally {
	rmSync(temporary, { recursive: true, force: true });
}
