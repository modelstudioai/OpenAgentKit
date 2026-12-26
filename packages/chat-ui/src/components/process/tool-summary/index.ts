import toolSummaryStrings, { type ToolSummaryStrings } from "./strings.ts";

/**
 * 工具调用摘要：已知工具给「动词 + 操作对象徽标」（如 读取文件 / desktop.css），
 * 未知工具回退「工具名 + 参数预览徽标」。徽标缺失字段时自动省略。
 */

export { type ToolSummaryStrings, toolSummaryStrings };

export interface ToolSummary {
	verb: string;
	badge?: string;
}

/** 执行过程收起时按首次出现顺序保留来源，纯思考、澄清和未知调用不推测位置。 */
export function sourceSummary(
	parts: readonly { type: string; toolSource?: "local" | "cloud" }[],
	strings: ToolSummaryStrings,
) {
	const labels = new Set<string>();
	for (const part of parts) if (part.type === "tool" && part.toolSource) labels.add(strings.source[part.toolSource]);
	return Array.from(labels).join(" · ");
}

interface SummaryInput {
	name: string;
	input?: unknown;
	toolSource?: "local" | "cloud";
	extensionLabel?: string;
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

/** 两端同类操作用相同动词，位置由事件独立标识。摘要不回显写入内容、搜索词或本机命令参数。 */
function actionSummary(name: string, input: unknown, verbs: ToolSummaryStrings["verbs"]): ToolSummary | undefined {
	const path = field(input, "file_path") ?? field(input, "path") ?? field(input, "filename");
	function summary(verb: string, value?: string) {
		return value ? { verb, badge: basename(value) } : { verb };
	}
	switch (name) {
		case "read":
			return summary(verbs.readFile, path);
		case "edit":
			return summary(verbs.editFile, path);
		case "write":
			return summary(verbs.writeFile, path);
		case "list":
			return summary(verbs.list, path ?? ".");
		case "glob":
			return summary(verbs.glob, field(input, "pattern") ?? path);
		case "grep":
			return summary(verbs.grep, field(input, "glob") ?? field(input, "pattern") ?? path);
	}
}

function localSummary(name: string, input: unknown, verbs: ToolSummaryStrings["verbs"], label?: string): ToolSummary {
	if (name === "kit_local_catalog") return { verb: verbs.catalog };
	if (name === "kit_local_shell") {
		const program = field(input, "command")
			?.trimStart()
			.match(/^([\w.-]+)(?:\s|$)/)?.[1];
		return program ? { verb: verbs.runCommand, badge: truncate(program) } : { verb: verbs.runCommand };
	}
	const direct = name.startsWith("kit_local_") ? actionSummary(name.slice(10), input, verbs) : undefined;
	if (direct) return direct;
	let verb = verbs.extension;
	if (name.startsWith("kit_local_mcp_")) verb = verbs.mcp;
	if (name.startsWith("kit_local_skill_read_")) verb = verbs.skill;
	if (name.startsWith("kit_local_skill_run_")) verb = verbs.script;
	return label ? { verb, badge: label } : { verb };
}

function fileSummary(name: string, input: unknown, verbs: ToolSummaryStrings["verbs"]): ToolSummary {
	const args = parameters(input);
	const read = name === "read_file";
	const target = field(args, read ? "filename" : "path") ?? field(args, read ? "path" : "filename");
	return target ? { verb: read ? verbs.readFile : verbs.writeFile, badge: basename(target) } : { verb: name };
}

export function toolSummary(
	{ name, input, toolSource, extensionLabel }: SummaryInput,
	strings: ToolSummaryStrings = toolSummaryStrings["zh-CN"],
): ToolSummary {
	const { verbs } = strings;
	if (toolSource === "cloud" && extensionLabel) return { verb: verbs.mcp, badge: extensionLabel };
	if (toolSource !== "cloud" && name === "kit_local_call") {
		const call = parameters(input);
		const tool = field(call, "name");
		if (!tool || !/^[\w-]{1,64}$/.test(tool)) return { verb: verbs.extension };
		return localSummary(tool, parameters(call?.arguments), verbs, extensionLabel);
	}
	if (name.startsWith("kit_local_"))
		return toolSource === "cloud" ? { verb: name } : localSummary(name, parameters(input), verbs, extensionLabel);
	return remoteSummary(name, input, verbs);
}

function remoteSummary(name: string, input: unknown, verbs: ToolSummaryStrings["verbs"]) {
	const action = actionSummary(name, parameters(input), verbs);
	if (action) return action;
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
