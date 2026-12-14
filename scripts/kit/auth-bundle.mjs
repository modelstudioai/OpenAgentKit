/** 从三个干净版本的 build:release 产物组装单一升级介质。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const [out, ...trees] = process.argv.slice(2);
assert(out && trees.length === 3, "auth-bundle.mjs 新目录 A源码 B源码 C源码");
const root = resolve(out);
await mkdir(root);
const require = createRequire(resolve("apps/server/package.json"));
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const files = ["auth-upgrade.mjs", "auth-ownership.mjs", "auth-inspect.mjs"];
for (const name of files) await copyFile(join("scripts/kit", name), join(root, name));
await copyFile("docs/auth-delivery.md", join(root, "README.md"));
await copyFile("docs/desktop-deployment.md", join(root, "desktop-deployment.md"));
files.push("desktop-deployment.md");
files.push("README.md");
for (const [index, batch] of ["A", "B", "C"].entries()) {
	const source = resolve(trees[index]);
	const stage = join(root, batch);
	await mkdir(stage);
	assert(
		!execFileSync("git", ["status", "--porcelain"], { cwd: source, encoding: "utf8" }).trim(),
		"必须从干净检出组装",
	);
	if (batch !== "A") {
		const sdk = join(stage, "sdk.tgz");
		execFileSync("pnpm", ["pack", "--pack-destination", stage], { cwd: join(source, "packages/sdk"), stdio: "pipe" });
		const [name] = await readdir(stage);
		await rename(join(stage, name), sdk);
		await copyFile(join(source, "apps/server/openapi.json"), join(stage, "openapi.json"));
		files.push(batch + "/sdk.tgz", batch + "/openapi.json");
	}
	const archive = join(stage, "kit-release.tgz");
	await copyFile(join(source, ".scratch/kit-release.tgz"), archive);
	execFileSync(process.execPath, ["scripts/kit/auth-delivery.mjs", batch, source, archive, root], { stdio: "inherit" });
	files.push(
		...(await readFile(join(stage, "SHA256SUMS"), "utf8"))
			.trim()
			.split("\n")
			.map((line) => batch + "/" + line.slice(66)),
	);
	const cleanup = batch === "C";
	const method = batch === "A" ? "captureAuthBaseline" : "loadAuthBaseline";
	// 只连接存储，避免监听 HTTP、运行队列或启动业务恢复任务。
	await build({
		stdin: {
			contents: `
 import {loadConfig} from "./config.ts";
 import {openDatabaseConnection} from "./store/connect.ts";
 import {${method}} from "./service/shared/auth-baseline.ts";
 ${cleanup ? "export async function cleanup(){" : ""}
 const config=loadConfig(process.env);
 if(process.argv[2]!=="validate"){
 const db=await openDatabaseConnection(config${cleanup ? ', "approved-cleanup"' : ""});
 try{await ${method}(db,config)}finally{await db.close()}
 }
 ${cleanup ? "}" : ""}
 `,
			resolveDir: join(source, "apps/server/src"),
			loader: "ts",
		},
		tsconfig: join(source, "apps/server/tsconfig.json"),
		bundle: true,
		packages: "external",
		format: "esm",
		target: "node24",
		platform: "node",
		outfile: join(stage, "offline.mjs"),
	});
	files.push(batch + "/offline.mjs");
}
const sums = [];
for (const file of files) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(join(root, file))) hash.update(chunk);
	sums.push(hash.digest("hex") + "  " + file);
}
await writeFile(join(root, "SHA256SUMS"), sums.join("\n") + "\n");
execFileSync("tar", ["-czf", root + ".tgz", "-C", root, "."]);
