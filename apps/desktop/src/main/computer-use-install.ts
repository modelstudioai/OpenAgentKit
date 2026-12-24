import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const maxBytes = 350 * 1024 * 1024;
export interface ComputerUseRelease {
	url: string;
	sha256: string;
}
export interface ComputerUseRuntime {
	python: string;
	client: string;
}

export function validComputerUseRelease(release?: ComputerUseRelease): release is ComputerUseRelease {
	return (
		!!release &&
		/^[a-f0-9]{64}$/.test(release.sha256) &&
		URL.canParse(release.url) &&
		new URL(release.url).protocol === "https:"
	);
}

async function verify(root: string): Promise<ComputerUseRuntime> {
	const app = join(root, "Freefall.app");
	const client = join(root, "freefall-client");
	const python = join(app, "Contents/Resources/brain/python/bin/python3");
	await access(python);
	for (const path of [app, client]) {
		await exec("/usr/bin/codesign", ["--verify", "--strict", path], { timeout: 8000 });
	}
	return { python, client };
}

export async function installComputerUse(
	cache: string,
	release: ComputerUseRelease | undefined,
	developmentRoot: string | undefined,
	signal: AbortSignal,
): Promise<ComputerUseRuntime> {
	await mkdir(cache, { recursive: true, mode: 0o700 });
	if (developmentRoot) return verify(resolve(developmentRoot));
	if (!validComputerUseRelease(release)) {
		throw new Error("此版本尚未配置 Freefall 无头组件");
	}
	const installed = join(cache, release.sha256);
	const cached = await verify(installed).catch(() => undefined);
	if (cached) return cached;
	const stage = await mkdtemp(join(cache, ".runtime-"));
	try {
		const response = await fetch(release.url, { redirect: "error", signal });
		if (!response.ok || !response.body) throw new Error("无法下载 Freefall 无头组件");
		const archive = join(stage, "runtime.zip");
		const hash = createHash("sha256");
		let bytes = 0;
		const verifyBytes = new Transform({
			transform(chunk: Buffer, _encoding, done) {
				bytes += chunk.length;
				if (bytes > maxBytes) return done(new Error("Freefall 组件超过大小上限"));
				hash.update(chunk);
				done(null, chunk);
			},
		});
		await pipeline(
			Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
			verifyBytes,
			createWriteStream(archive, { flags: "wx", mode: 0o600 }),
			{ signal },
		);
		if (hash.digest("hex") !== release.sha256) throw new Error("Freefall 无头组件校验失败");
		const content = join(stage, "content");
		await exec("/usr/bin/ditto", ["-x", "-k", archive, content], { signal, timeout: 60_000 });
		await verify(content);
		signal.throwIfAborted();
		await rename(content, installed);
		return verify(installed);
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}
