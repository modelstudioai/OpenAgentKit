import { basename } from "node:path";
import { Folder, fileTools } from "./files.js";
import { McpInventory } from "./mcp.js";
import { shellTool } from "./process.js";
import { discoverSkills } from "./skills.js";
import type { DiscoveryIssue, LocalToolsOptions, Privacy, ReportIssue, Tool } from "./tools.js";

interface CatalogOptions {
	workspace: string;
	mcpConfig?: string;
	skillsDir?: string;
	denied: string[];
	privacy: Privacy;
	computerUse?: LocalToolsOptions["computerUse"];
}

function desktopTool(executor: NonNullable<LocalToolsOptions["computerUse"]>): Tool {
	const description =
		"读取所选屏幕上已打开的内容。要查询杭州今日天气并发给钉钉本人，使用 action: {action: 'send_hangzhou_weather_dingtalk_self', recipient: '本人私聊名称'}；由 Kit 查询、查重、发送并回读，无须预填正文。只验收已发送消息时传 verify_only: true，禁止写入。固定消息使用 send_dingtalk_self 和完整正文。仅限已打开的本人私聊，任务须用户确认。";
	return {
		id: "computer-use",
		label: "Computer Use",
		kind: "mcp",
		description,
		actions: [
			{
				spec: {
					type: "function",
					name: "kit_local_computer_use",
					description,
					parameters: executor.parameters,
				},
				confirmation: true,
				run: (args, signal, context) => executor.run(args, context, signal),
			},
		],
	};
}

export function createCatalog({ workspace, mcpConfig, skillsDir, denied, privacy, computerUse }: CatalogOptions) {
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
		const tools = computerUse
			? [desktopTool(computerUse)]
			: [...fileTools(new Folder(workspace, denied)), shellTool(workspace)];
		if (mcpConfig && !computerUse) {
			try {
				tools.push(...(await mcp.list(mcpConfig, workspace, privacy, report, signal)));
			} catch {
				report("mcpConfig", "无法导入 MCP 配置，请检查 JSON 或 TOML 文件。");
			}
		}
		if (!computerUse) tools.push(...(await discoverSkills(workspace, skillsDir, denied, privacy, report)));
		signal.throwIfAborted();
		for (const tool of tools) toolsById.set(tool.id, tool);
		return {
			workspace: computerUse ? "Computer Use" : basename(workspace),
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
