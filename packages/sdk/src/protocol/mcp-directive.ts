/**
 * MCP 输入标记（ADR-0016 的 MCP 扩展）：与技能标记同边界的意图标记——`@name` 在编辑区
 * 投影成 chip，发送后保留在正文里表达「希望用到该 MCP」的意图，模型自主决定是否调用；
 * 不转换为协议 token（MA 无对应合同）。语法常量冻结在此，任何改动需先改 ADR-0016 与
 * docs/protocol.md。
 */

/** 输入侧标记前缀。交互层在标记后插入一个分隔空格；空格不属标记本体。 */
export const MCP_INPUT_PREFIX = "@";

export interface McpInputMarker {
	name: string;
	start: number;
	end: number;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 扫描文本中名单内 MCP 名的输入标记，产出标记名与位置（`@name` 本体，不含尾随分隔空格），
 * 按出现顺序返回；供交互层做 chip 投影与原子删除。词中出现（`asd@name`）、邮箱形态
 * （`user@name`）与未知名不计入。
 */
export function mcpInputMarkerRanges(text: string, knownMcps: readonly string[]): McpInputMarker[] {
	if (knownMcps.length === 0 || !text) return [];
	const pattern = new RegExp(`(^|\\s)@(${knownMcps.map(escapeRegExp).join("|")})(?=\\s|$)`, "g");
	const markers: McpInputMarker[] = [];
	for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
		const raw = match[0];
		const at = raw.indexOf(MCP_INPUT_PREFIX);
		const start = match.index + at;
		const name = raw.slice(at + MCP_INPUT_PREFIX.length);
		markers.push({ name, start, end: start + MCP_INPUT_PREFIX.length + name.length });
	}
	return markers;
}
