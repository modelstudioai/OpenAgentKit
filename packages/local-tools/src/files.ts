import { randomUUID } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { lstat, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, matchesGlob, relative, sep } from "node:path";
import { z } from "zod";
import { action, LocalError, MAX_OUTPUT, success, type Tool } from "./tools.js";

const fileLimit = 512 * 1024;
const pathArg = z.string().min(1).max(1024);
const hidden =
	/^(?:\.git|\.ssh|\.gnupg|\.aws|\.kube|\.openagentkit|\.codex|\.agents|\.claude|\.npmrc|\.netrc|\.pypirc|\.env(?:\..*)?|mcp.*\.(?:json|toml)|config\.toml|.*(?:credentials?|secrets?|id_rsa|id_ed25519).*|.*\.(?:key|pem|pfx|p12|sqlite|db))$/i;

function within(root: string, target: string) {
	const rel = relative(root, target);
	return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

function blocked() {
	return new LocalError("路径不在授权范围、包含敏感配置、链接或不是常规文件。");
}

function pathSegments(input: string) {
	if (/[\0:\\]/.test(input) || isAbsolute(input)) throw blocked();
	const parts = input.split("/");
	for (const part of parts) {
		if (!part || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)) throw blocked();
	}
	return parts;
}

/** 受保护轮次必须逐字匹配用户选定的工作区相对文件名，禁止先规整再匹配。 */
export function isFilePath(value: unknown): value is string {
	if (typeof value !== "string" || value.length > 512 || /\p{Cc}/u.test(value)) return false;
	try {
		return pathSegments(value).every((part) => part === part.trim());
	} catch {
		return false;
	}
}

function protectText(text: string) {
	if (
		text.includes("\0") ||
		/["']?mcp_?servers["']?\s*[:.=]/i.test(text) ||
		/-----BEGIN [^\r\n]*PRIVATE KEY-----/i.test(text)
	)
		throw blocked();
	return text;
}

function append(rows: Iterable<string>, results: string[]) {
	for (const row of rows) {
		results.push(row);
		if (results.length >= 200 || results.join("\n").length >= MAX_OUTPUT) return false;
	}
	return true;
}

const truncated = "\n[搜索已截断]";

function* matches(text: string, query: string, path: string) {
	for (const [i, line] of text.split("\n").entries()) {
		if (line.includes(query)) yield `${path}:${i + 1}: ${line.slice(0, 500)}`;
	}
}

export class Folder {
	constructor(
		readonly root: string,
		private readonly denied: string[],
	) {}

	private visible(path: string) {
		return !hidden.test(basename(path)) && !this.denied.some((dir) => within(dir, path));
	}

	// 所有文件工具和 Skill 资源共用同一校验。逐段拒绝符号链接及 Windows 路径别名。
	async resolve(input: string, create = false) {
		if ((await realpath(this.root)) !== this.root) throw blocked();
		if (input === ".") return this.root;
		const parts = pathSegments(input);
		let path = this.root;
		for (const [i, part] of parts.entries()) {
			path = join(path, part);
			if (!this.visible(path)) throw blocked();
			const last = i === parts.length - 1;
			const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT" && create && last) return null;
				throw blocked();
			});
			if (!stats) continue;
			if (stats.isSymbolicLink() || (!stats.isDirectory() && (!last || !stats.isFile() || stats.nlink !== 1)))
				throw blocked();
			const actual = await realpath(path);
			if (!within(this.root, actual) || !this.visible(actual)) throw blocked();
		}
		return path;
	}

	private async snapshot(input: string, signal: AbortSignal) {
		signal.throwIfAborted();
		const path = await this.resolve(input);
		const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
		try {
			const info = await file.stat();
			if (!info.isFile() || info.nlink !== 1 || info.size > fileLimit)
				throw new LocalError("仅支持不超过 512 KiB 的文本文件。");
			const current = await lstat(await this.resolve(input));
			if (current.dev !== info.dev || current.ino !== info.ino) throw blocked();
			const bytes = Buffer.alloc(info.size + 1);
			const { bytesRead } = await file.read(bytes);
			const after = await lstat(path);
			if (
				bytesRead !== info.size ||
				after.dev !== info.dev ||
				after.ino !== info.ino ||
				after.size !== info.size ||
				after.ctimeMs !== info.ctimeMs
			)
				throw new LocalError("读取期间文件已变更，请稍后重新读取。");
			const raw = bytes.subarray(0, bytesRead);
			return { raw, text: protectText(new TextDecoder("utf-8", { fatal: true }).decode(raw)) };
		} finally {
			await file.close();
		}
	}

	async text(input: string, signal: AbortSignal) {
		return (await this.snapshot(input, signal)).text;
	}

	async readLines(input: string, start: number, lines: number, signal: AbortSignal) {
		const { raw, text } = await this.snapshot(input, signal);
		const result = success(
			text
				.split("\n")
				.slice(start - 1, start - 1 + lines)
				.join("\n"),
		);
		// 对照读取时的原始字节，排除行切片、丢失尾换行和解码器去掉 BOM 等情况。
		if (start === 1 && Buffer.from(result.output).equals(raw))
			result.read_proof = { complete: true, bytes: raw.length };
		return result;
	}

	async replace(input: string, content: string, signal: AbortSignal) {
		const path = await this.resolve(input, true);
		if (path === this.root || Buffer.byteLength(content) > fileLimit) throw blocked();
		const temp = join(dirname(path), ".kit-" + randomUUID());
		const stat = await lstat(path).catch(() => undefined);
		if (stat && !stat.isFile()) throw blocked();
		const file = await open(temp, "wx", stat ? stat.mode & 0o777 : 0o600);
		try {
			await file.writeFile(content, { signal }).finally(() => file.close());
			await this.resolve(input, true);
			signal.throwIfAborted();
			await rename(temp, path);
		} finally {
			await unlink(temp).catch(() => {});
		}
		return success("文件已保存。");
	}

	private entry(next: string, item: Dirent) {
		const path = join(next, item.name);
		if (!this.visible(path) || item.isSymbolicLink() || item.name === "node_modules") return;
		const rel = relative(this.root, path).split(sep).join("/");
		return item.isDirectory() ? rel + "/" : rel;
	}

	private async *walk(dir: string, recurse: boolean, signal: AbortSignal) {
		const queue = [dir];
		let visited = 0;
		for (const next of queue) {
			for await (const item of await opendir(next)) {
				signal.throwIfAborted();
				if (++visited > 5000) {
					yield null;
					return;
				}
				const rel = this.entry(next, item);
				if (!rel) continue;
				if (rel.endsWith("/") && recurse) queue.push(await this.resolve(rel.slice(0, -1)));
				else yield rel;
			}
		}
	}

	private async rows(rel: string, query: string | undefined, signal: AbortSignal) {
		if (!query) return [rel];
		return matches(await this.text(rel, signal).catch(() => ""), query, rel);
	}

	async search(input: string, signal: AbortSignal, pattern?: string, query?: string) {
		const dir = await this.resolve(input);
		const results: string[] = [];
		let read = 0;
		const maxFiles = query ? 200 : 5000;
		for await (const rel of this.walk(dir, !!pattern || !!query, signal)) {
			if (!rel) return success(results.join("\n") + truncated);
			if (pattern && !matchesGlob(rel, pattern)) continue;
			if (++read > maxFiles) return success(results.join("\n") + truncated);
			const rows = await this.rows(rel, query, signal);
			if (!append(rows, results)) return success(results.join("\n") + truncated);
		}
		return success(results.join("\n") || "没有匹配项。");
	}
}

export function fileTools(folder: Folder): Tool[] {
	const path = pathArg.optional();
	const actions = [
		action(
			"kit_local_read",
			"按工作区相对路径读取文本，起始行从 1 开始，仅表示选取范围。返回文本不附加行号。原样复制保留原有数字、制表符和换行，不添加行号、缩进或代码围栏。读取不全或已脱敏时不要声称全文一致。",
			z.strictObject({
				path: pathArg,
				start_line: z.number().int().positive().optional(),
				lines: z.number().int().positive().max(1000).optional(),
			}),
			({ path, start_line = 1, lines = 300 }, signal) => folder.readLines(path, start_line, lines, signal),
		),
		action(
			"kit_local_list",
			"列出工作区相对目录的直接子项。根目录请省略 path 或传点号（.），不能传空字符串。",
			z.strictObject({ path }),
			({ path }, signal) => folder.search(path ?? ".", signal),
		),
		action(
			"kit_local_glob",
			"按工作区相对 glob 匹配文件，例如 **/*.ts。",
			z.strictObject({ path, pattern: z.string().min(1).max(256) }),
			({ path, pattern }, signal) => folder.search(path ?? ".", signal, pattern),
		),
		action(
			"kit_local_grep",
			"在工作区按字面文本搜索，可用 glob 筛选文件。结果中的文件名和行号用于定位，原样复制请读取源文件，汇总保留原有任务编号。",
			z.strictObject({ path, query: z.string().min(1).max(512), pattern: z.string().min(1).max(256).optional() }),
			({ path, pattern, query }, signal) => folder.search(path ?? ".", signal, pattern, query),
		),
		action(
			"kit_local_write",
			"在工作区已有目录中新建文件或替换完整文件内容。保存成功后不要再次提交相同路径和正文。拒绝或结果不明时停止，不换调用重试。",
			z.strictObject({ path: pathArg, content: z.string() }),
			({ path, content }, signal) => folder.replace(path, content, signal),
			true,
		),
		action(
			"kit_local_edit",
			"将文件中唯一一处 old_text 替换为 new_text。",
			z.strictObject({ path: pathArg, old_text: z.string().min(1), new_text: z.string() }),
			async ({ path, old_text, new_text }, signal) => {
				const text = await folder.text(path, signal);
				const first = text.indexOf(old_text);
				if (first < 0 || first !== text.lastIndexOf(old_text)) throw new LocalError("原文不存在或出现多次。");
				return folder.replace(
					path,
					text.replace(old_text, () => new_text),
					signal,
				);
			},
			true,
		),
	];
	const labels = ["读取文件", "列出目录", "查找文件", "搜索文本", "写入文件", "编辑文件"];
	return actions.map((a, i) => ({
		id: a.spec.name.slice("kit_local_".length),
		label: labels[i] ?? a.spec.name,
		kind: "file",
		description: a.spec.description,
		actions: [a],
	}));
}
