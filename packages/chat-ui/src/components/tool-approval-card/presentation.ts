import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import { parseToolArguments } from "@openagentkit/sdk/protocol";
import type { ToolApprovalCardStrings } from "./strings.ts";

export function serialize(value: unknown, strings: ToolApprovalCardStrings): string {
	try {
		return JSON.stringify(value, null, 2) ?? strings.noParams;
	} catch {
		return strings.paramError;
	}
}

/** 参数摘要：首个字符串参数的 key: value；多数场景无需展开即可判断。 */
export function paramSummary(args: unknown): string | undefined {
	const truncate = (text: string) => {
		const compact = text.replace(/\s+/g, " ").trim();
		return compact.length > 40 ? `${compact.slice(0, 40)}…` : compact;
	};
	if (!args || typeof args !== "object" || Array.isArray(args))
		return typeof args === "string" && args.trim() ? truncate(args) : undefined;
	for (const [key, value] of Object.entries(args)) {
		if (typeof value === "string" && value.length > 0) return `${key}: ${truncate(value)}`;
	}
	return undefined;
}

export function writeDetails(approval: ChatToolApproval, strings: ToolApprovalCardStrings) {
	const args = parseToolArguments(approval.arguments);
	const path = typeof args?.file_path === "string" && args.file_path.trim() ? args.file_path : strings.pathUnknown;
	const content =
		approval.name === "write" && typeof args?.content === "string"
			? args.content
			: serialize(args ?? approval.arguments, strings);
	return { path, content, target: approval.write_target };
}
