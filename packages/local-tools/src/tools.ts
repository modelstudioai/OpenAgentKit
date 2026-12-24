import { createHash } from "node:crypto";
import { z } from "zod";

export interface LocalToolsOptions {
	workspace: string;
	mcpConfig?: string;
	skillsDir?: string;
	stateDir?: string;
	serverOrigin?: string;
	computerUse?: {
		parameters: Record<string, unknown>;
		run(args: Record<string, unknown>, context: ActionContext, signal: AbortSignal): Promise<Result>;
	};
}

export interface ActionContext {
	sessionId: string;
	call: { request_event_id: string; call_id: string; session_thread_id?: string };
}

export interface FunctionDefinition {
	type: "function";
	name: string;
	description: string;
	parameters: Record<string, unknown>;
}

export interface Result {
	output: string;
	is_error: boolean;
}

export interface Action {
	spec: FunctionDefinition;
	confirmation: boolean;
	run(args: Record<string, unknown>, signal: AbortSignal, context: ActionContext): Promise<Result>;
}

export interface Tool {
	id: string;
	label: string;
	kind: "file" | "shell" | "mcp" | "skill";
	description: string;
	/** 仅供客户端本地化显示，不写入 Function 声明。 */
	interpreter?: "/bin/sh" | "PowerShell";
	source?: "user" | "project" | "manual";
	directory?: ".agents" | ".codex" | ".claude";
	title?: string;
	summary?: string;
	actions: Action[];
}

export interface DiscoveryIssue {
	code: "mcpConfig" | "mcpUnavailable" | "skillDirectory" | "skillUnreadable";
	name?: string;
}

export type ReportIssue = (code: DiscoveryIssue["code"], diagnostic: string, name?: string) => void;

export function sha(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

export function toolName(prefix: string, value: string) {
	const suffix = value.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 25);
	return `kit_local_${prefix}_${suffix}_${sha(value).slice(0, 12)}`;
}

// 只有固定的本地说明可以直接返回，系统错误、stderr 与 MCP 异常原文不跨边界。
export class LocalError extends Error {}

export function message(error: unknown) {
	return error instanceof LocalError ? error.message : "本地操作失败，请在本机检查配置、路径和权限。";
}

export function success(output: string): Result {
	return { output, is_error: false };
}

export function failure(output: string): Result {
	return { output, is_error: true };
}

export function action<T extends z.ZodObject>(
	name: string,
	description: string,
	schema: T,
	run: (args: z.output<T>, signal: AbortSignal) => Promise<Result>,
	confirmation = false,
): Action {
	const { $schema, ...parameters } = z.toJSONSchema(schema, { target: "draft-7" });
	return {
		spec: { type: "function", name, description, parameters },
		confirmation,
		run(args, signal) {
			const parsed = schema.safeParse(args);
			if (!parsed.success) throw new LocalError("本地工具参数无效。");
			return run(parsed.data, signal);
		},
	};
}

export const MAX_OUTPUT = 24 * 1024;

export class Privacy {
	private readonly secrets = new Set<string>();

	constructor(private readonly roots: string[]) {}

	remember(values: string[]) {
		for (const value of values) {
			if (value) this.secrets.add(value);
		}
	}

	clean(data: string, max = MAX_OUTPUT) {
		let text = data;
		for (const secret of this.secrets) text = text.replaceAll(secret, "[已隐藏]");
		for (const root of this.roots) {
			if (root.length > 1) text = text.replaceAll(root, "[本机目录]");
		}
		text = text
			.replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/gi, "[已隐藏]")
			.replace(/(?:sk-|gh[pousr]_|github_pat_|AKIA|LTAI)[\w-]{10,}/g, "[已隐藏]")
			.replace(/(?:Bearer|Basic)\s+[^\s"']+/gi, "[已隐藏]")
			.replace(
				/((?:password|passwd|token|secret|api[_-]?key|access[_-]?key|authorization|cookie)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
				"$1[已隐藏]",
			);
		if (Buffer.byteLength(text) <= max) return text;
		return (
			Buffer.from(text)
				.subarray(0, max - 32)
				.toString("utf8") + "\n[输出已截断]"
		);
	}
}
