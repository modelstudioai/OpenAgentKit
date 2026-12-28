import { lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { Folder } from "./files.js";
import { runProcess } from "./process.js";
import { action, LocalError, type Privacy, type ReportIssue, success, type Tool, toolName } from "./tools.js";

interface SkillOrigin {
	source: NonNullable<Tool["source"]>;
	directory?: Tool["directory"];
}

// 旧来源标签也是持久调用身份的一部分，展示语言变化不能影响工具名。
const sourceLabels = { user: "用户", project: "项目", manual: "手动" };
const sourceLabel = (origin: SkillOrigin) => sourceLabels[origin.source] + (origin.directory ?? "");

const interpreters = new Map<string, string[]>([
	[".py", [process.platform === "win32" ? "python" : "python3"]],
	[".sh", ["/bin/sh"]],
	[".js", ["node"]],
	[".mjs", ["node"]],
	[".cjs", ["node"]],
	[".ps1", ["powershell.exe", "-NoProfile", "-NonInteractive", "-File"]],
]);

// 探测阶段仅解析开头的元数据；正文、相对引用和脚本在具体调用时才读取。
async function metadata(root: string) {
	const path = join(root, "SKILL.md");
	const info = await lstat(path);
	if (!info.isFile() || info.nlink !== 1) throw new LocalError("Skill 入口不可用。");
	const file = await open(path, "r");
	try {
		const bytes = Buffer.alloc(8192);
		const { bytesRead } = await file.read(bytes);
		const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(bytes.subarray(0, bytesRead).toString("utf8"));
		if (!header?.[1]) return {};
		return z
			.object({ name: z.string().optional(), description: z.string().optional() })
			.parse(parse(header[1], { maxAliasCount: 0 }));
	} finally {
		await file.close();
	}
}

async function skill(
	root: string,
	origin: SkillOrigin,
	workspace: string,
	denied: string[],
	privacy: Privacy,
): Promise<Tool> {
	const meta = await metadata(root);
	const source = sourceLabel(origin);
	const label = privacy.clean(meta.name?.trim() || basename(root), 100);
	const qualified = `${label}（${source}）`;
	const id = `skill:${source}:${basename(root)}`;
	const summary = privacy.clean(meta.description?.trim() || "", 512);
	const description = summary || "读取本地 Skill 使用说明及相对引用。";
	const folder = new Folder(root, denied);
	const read = action(
		toolName("skill_read", id),
		`本机 Skill ${qualified}。${summary ? `${summary}\n` : ""}传 {} 读取 SKILL.md，按需用 path 读取相对引用，再按说明使用已授权的工具。`,
		z.strictObject({ path: z.string().min(1).max(1024).optional() }),
		async ({ path }, signal) => success(await folder.text(path ?? "SKILL.md", signal)),
	);
	const actions = [read];
	if (
		await lstat(join(root, "scripts")).then(
			(info) => info.isDirectory(),
			() => false,
		)
	) {
		actions.push(
			action(
				toolName("skill_run", id),
				`本机 Skill ${qualified}。按 SKILL.md 的说明运行 scripts/ 下的脚本，工作目录为当前工作区。`,
				z.strictObject({
					path: z.string().startsWith("scripts/").max(1024),
					args: z.array(z.string().max(2048)).max(64).optional(),
				}),
				async ({ path, args }, signal) => {
					const resolved = await folder.resolve(path);
					const [command, ...flags] = interpreters.get(extname(path).toLowerCase()) ?? [];
					if (!command || !(await lstat(resolved)).isFile()) throw new LocalError("不支持该脚本类型。");
					return runProcess(command, [...flags, resolved, ...(args ?? [])], workspace, signal);
				},
				true,
			),
		);
	}
	return {
		id,
		label: qualified,
		title: label,
		summary,
		...origin,
		description,
		kind: "skill",
		actions,
	};
}

async function skillDirs(dir: string, source: SkillOrigin["source"], report: ReportIssue) {
	const real = await realpath(dir).catch(() => null);
	if (!real || (source !== "manual" && real !== dir)) {
		if (source === "manual") report("skillDirectory", "手动指定的 Skill 目录不可用。");
		return [];
	}
	const entries = await readdir(real, { withFileTypes: true }).catch(() => []);
	const dirs = entries.some((entry) => entry.name === "SKILL.md")
		? [real]
		: entries
				.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
				.map((entry) => join(real, entry.name));
	return dirs.slice(0, 256);
}

export async function discoverSkills(
	workspace: string,
	manual: string | undefined,
	denied: string[],
	privacy: Privacy,
	report: ReportIssue,
) {
	const sources = new Map<string, SkillOrigin>();
	for (const [source, dir] of [
		["user", homedir()],
		["project", workspace],
	] as const) {
		for (const directory of [".agents", ".codex", ".claude"] as const) {
			sources.set(join(dir, directory, "skills"), { source, directory });
		}
	}
	if (manual) sources.set(manual, { source: "manual" });
	const seen = new Set<string>();
	const tools: Tool[] = [];
	for (const [dir, origin] of sources) {
		for (const path of await skillDirs(dir, origin.source, report)) {
			if (seen.has(path)) continue;
			seen.add(path);
			try {
				tools.push(await skill(path, origin, workspace, denied, privacy));
			} catch {
				const name = basename(path);
				report("skillUnreadable", privacy.clean(`${sourceLabel(origin)} 中的 ${name} 无法读取 SKILL.md。`, 240), name);
			}
		}
	}
	return tools;
}
