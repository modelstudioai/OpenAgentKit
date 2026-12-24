import { basename } from "node:path";
import { Folder, fileTools } from "./files.js";
import { McpInventory } from "./mcp.js";
import { shellTool } from "./process.js";
import { discoverSkills } from "./skills.js";
import type { DiscoveryIssue, Privacy, ReportIssue, Tool } from "./tools.js";

interface CatalogOptions {
	workspace: string;
	mcpConfig?: string;
	skillsDir?: string;
	denied: string[];
	privacy: Privacy;
}

export function createCatalog({ workspace, mcpConfig, skillsDir, denied, privacy }: CatalogOptions) {
	const mcp = new McpInventory();
	const toolsById = new Map<string, Tool>();

	async function close() {
		toolsById.clear();
		await mcp.close();
	}

	async function list(signal: AbortSignal) {
		await close();
		const diagnostics: string[] = [];
		const issues: DiscoveryIssue[] = [];
		// 两份清单由同一处同步写入，兼容旧客户端的诊断文案和并发发现顺序。
		const report: ReportIssue = (code, diagnostic, name) => {
			const safeName = name && basename(privacy.clean(name, 180).replaceAll("\\", "/"));
			diagnostics.push(diagnostic);
			issues.push(safeName ? { code, name: safeName } : { code });
		};
		const tools = [...fileTools(new Folder(workspace, denied)), shellTool(workspace)];
		if (mcpConfig) {
			try {
				tools.push(...(await mcp.list(mcpConfig, workspace, privacy, report, signal)));
			} catch {
				report("mcpConfig", "无法导入 MCP 配置，请检查 JSON 或 TOML 文件。");
			}
		}
		tools.push(...(await discoverSkills(workspace, skillsDir, denied, privacy, report)));
		signal.throwIfAborted();
		for (const tool of tools) toolsById.set(tool.id, tool);
		return {
			workspace: basename(workspace),
			diagnostics,
			issues,
			tools: [...toolsById.values()].map(({ actions, ...summary }) => ({
				...summary,
				functionNames: actions.map((action) => action.spec.name),
				confirmation: actions.some((action) => action.confirmation),
			})),
		};
	}

	return { list, get: (id: string) => toolsById.get(id), close };
}
