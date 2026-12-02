import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright-core";

const run = promisify(execFile);
const sdk = fileURLToPath(new URL("..", import.meta.url));

async function browserWorker(t, directory) {
	const server = createServer(async (req, res) => {
		if (req.url === "/") return res.setHeader("content-type", "text/html").end("<!doctype html>");
		if (req.url !== "/browser.js" && req.url !== "/browser-search-worker.js") return res.writeHead(404).end();
		res.setHeader("content-type", "text/javascript").end(await readFile(join(directory, req.url.slice(1))));
	});
	await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const browser = await chromium.launch({ executablePath: process.env.COLLAB_TEST_CHROME });
	t.after(() => browser.close());
	const page = await browser.newPage();
	await page.goto(`http://127.0.0.1:${server.address().port}`);
	const result = await page.evaluate(async () => {
		const { createBrowserClient } = await import("/browser.js");
		const client = createBrowserClient({ baseUrl: location.origin });
		const root = await navigator.storage.getDirectory();
		await root.getFileHandle("artifact.txt", { create: true });
		const registration = await client.registerLocalTools({ sessionId: crypto.randomUUID(), directoryHandle: root });
		await registration.dispose();
		const worker = new Worker(new URL("./browser-search-worker.js", location.href), { type: "module" });
		try {
			const result = new Promise((resolve, reject) => {
				worker.onmessage = ({ data }) => resolve(data);
				worker.onerror = (event) => reject(new Error(event.message));
			});
			worker.postMessage({ root, name: "glob", args: { pattern: "**/*.txt" } });
			return { names: registration.names, result: await result };
		} finally {
			worker.terminate();
		}
	});
	assert.ok(result.names.includes("local_glob"));
	assert.deepEqual(result.result.value.files, ["artifact.txt"]);
}

test("仓库外只安装一个协同 SDK 压缩包即可使用两个入口和随包 Worker", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "collaboration-install-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const consumer = join(directory, "consumer");
	await mkdir(consumer);
	await writeFile(join(consumer, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
	const npm = process.platform === "win32" ? "npm.cmd" : "npm";
	const options = {
		shell: process.platform === "win32",
		env: { ...process.env, npm_config_cache: join(directory, "cache") },
	};
	await run(npm, ["pack", "--ignore-scripts", "--offline", "--pack-destination", directory], { ...options, cwd: sdk });
	const tarball = (await readdir(directory)).find((name) => name.endsWith(".tgz"));
	assert.ok(tarball);
	await run(npm, ["install", "--ignore-scripts", "--offline", "--no-audit", "--no-fund", join(directory, tarball)], {
		...options,
		cwd: consumer,
	});
	const dist = join(consumer, "node_modules", "@openagentkit", "collaboration-sdk", "dist");
	await Promise.all(
		["browser.js", "browser-search-worker.js", "search-worker.js", "bash-job-worker.js"].map((entry) =>
			access(join(dist, entry)),
		),
	);
	await writeFile(
		join(consumer, "consumer.ts"),
		`
import {bindLocalReadWorkspace, createBashJobs, createLocalFileTools, createNodeClient, type BashOptions, type LocalFileToolResult} from "@openagentkit/collaboration-sdk/node";
import {createBrowserClient} from "@openagentkit/collaboration-sdk/browser";
declare const handle: FileSystemDirectoryHandle;
const options = {baseUrl:"http://localhost"};
createNodeClient(options).registerLocalTools({sessionId:"session",root:"/tmp/project",bash:true});
const root = "/tmp/project";
const bash: BashOptions = { isolation: "workspace", jobs: createBashJobs(), confirm: () => false };
const boundRoot = await bindLocalReadWorkspace(root, {kind:"directory",path:"."});
const result: LocalFileToolResult = await createLocalFileTools({root,boundRoot,bash}).execute({name:"glob",arguments:{pattern:"**/*"}});
void result;
createBrowserClient(options).registerLocalTools({sessionId:"session",directoryHandle:handle,access:"readwrite"});
`,
	);
	const tsc = join(dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))), "bin/tsc");
	await run(
		process.execPath,
		[tsc, "--strict", "--noEmit", "--target", "es2022", "--module", "nodenext", "consumer.ts"],
		{ cwd: consumer },
	);
	await Promise.all(
		["installed-node.mjs", "socket.mjs"].map((name) =>
			copyFile(join(sdk, "tests", "fixtures", name), join(consumer, name)),
		),
	);
	const env = { ...process.env };
	delete env.NODE_TEST_CONTEXT;
	const { stdout } = await run(process.execPath, ["--test", "--test-reporter=spec", "installed-node.mjs"], {
		cwd: consumer,
		env,
	});
	assert.match(stdout, /tests 3/);
	t.diagnostic(stdout.trim());
	if (process.env.COLLAB_TEST_CHROME) await browserWorker(t, dist);
});
