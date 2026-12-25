import toolSummaryStrings, { type ToolSummaryStrings } from "./strings.ts";

/**
 * 工具调用摘要：已知工具给「动词 + 操作对象徽标」（如 读取文件 / desktop.css），
 * 未知工具回退「工具名 + 参数预览徽标」。徽标缺失字段时自动省略。
 */

export interface ToolSummary {
	verb: string;
	badge?: string;
}

interface SummaryInput {
	name: string;
	input?: unknown;
}

function field(input: unknown, key: string): string | undefined {
	if (!input || typeof input !== "object") return undefined;
	const value = (input as Record<string, unknown>)[key];
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function truncate(text: string, max = 40): string {
	const compact = text.replace(/\s+/g, " ").trim();
	return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

function basename(path: string): string {
	const segments = path.split(/[/\\]/).filter(Boolean);
	return segments.at(-1) ?? path;
}

function firstStringField(input: unknown): string | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
	for (const value of Object.values(input as Record<string, unknown>)) {
		if (typeof value === "string" && value.length > 0) return truncate(value);
	}
	return undefined;
}

function fallbackBadge(input: unknown): string | undefined {
	if (typeof input === "string") return truncate(input);
	return firstStringField(input);
}

/** MA 的 arguments 可能是 JSON 文本。只读参数对象，流式未闭合时不把半截 JSON 当成摘要。 */
function parameters(input: unknown): Record<string, unknown> | undefined {
	if (typeof input === "string" && input.trimStart().startsWith("{")) {
		try {
			input = JSON.parse(input);
		} catch {
			return;
		}
	}
	return input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
}

/** 本机调用只摘取目标，不让文件内容、替换文本或命令参数进入折叠行。 */
function localSummary(name: string, input: unknown, verbs: ToolSummaryStrings["verbs"]): ToolSummary {
	switch (name) {
		case "kit_local_read":
		case "kit_local_write":
		case "kit_local_edit": {
			const verb = name === "kit_local_read" ? verbs.readFile : verbs.writeFile;
			const path = field(input, "path");
			return path ? { verb, badge: basename(path) } : { verb };
		}
		case "kit_local_shell": {
			const program = field(input, "command")
				?.trimStart()
				.match(/^([\w.-]+)(?:\s|$)/)?.[1];
			return program ? { verb: verbs.runCommand, badge: truncate(program) } : { verb: verbs.runCommand };
		}
		case "kit_local_glob":
		case "kit_local_grep": {
			const pattern = field(input, "pattern") ?? field(input, "path");
			return pattern ? { verb: verbs.search, badge: basename(pattern) } : { verb: verbs.search };
		}
		default:
			return { verb: name };
	}
}

function fileSummary(name: string, input: unknown, verbs: ToolSummaryStrings["verbs"]): ToolSummary {
	const args = parameters(input);
	const read = name === "read_file";
	const target = field(args, read ? "filename" : "path") ?? field(args, read ? "path" : "filename");
	return target ? { verb: read ? verbs.readFile : verbs.writeFile, badge: basename(target) } : { verb: name };
}

export function toolSummary(
	{ name, input }: SummaryInput,
	strings: ToolSummaryStrings = toolSummaryStrings["zh-CN"],
): ToolSummary {
	const { verbs } = strings;
	if (name === "kit_local_call") {
		const call = parameters(input);
		const tool = field(call, "name");
		if (!tool || !/^[\w-]{1,64}$/.test(tool)) return { verb: name };
		return localSummary(tool, call?.arguments, verbs);
	}
	if (name.startsWith("kit_local_")) return localSummary(name, parameters(input), verbs);
	switch (name) {
		case "read_file":
		case "write_file":
			return fileSummary(name, input, verbs);
		case "web_search": {
			const args = parameters(input);
			const query = field(args, "query") ?? field(args, "q") ?? field(args, "keyword");
			return query ? { verb: verbs.search, badge: truncate(query, 24) } : { verb: name };
		}
		case "bash":
		case "shell":
		case "execute_command": {
			const args = parameters(input);
			const command = field(args, "command") ?? field(args, "cmd");
			return command ? { verb: verbs.runCommand, badge: truncate(command) } : { verb: name };
		}
		default:
			return { verb: name, badge: fallbackBadge(input) };
	}
}
