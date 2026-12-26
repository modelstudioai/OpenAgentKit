import type { KitStringTable } from "../../kit-i18n/index.ts";

export interface ToolSummaryStrings {
	source: { local: string; cloud: string };
	verbs: {
		readFile: string;
		writeFile: string;
		editFile: string;
		list: string;
		glob: string;
		grep: string;
		search: string;
		runCommand: string;
		catalog: string;
		extension: string;
		mcp: string;
		skill: string;
		script: string;
	};
}

const toolSummaryStrings: KitStringTable<ToolSummaryStrings> = {
	"zh-CN": {
		source: { local: "本机", cloud: "云端" },
		verbs: {
			readFile: "读取文件",
			writeFile: "写入文件",
			editFile: "编辑文件",
			list: "列出目录",
			glob: "查找文件",
			grep: "搜索文本",
			search: "搜索",
			runCommand: "执行命令",
			catalog: "获取扩展清单",
			extension: "调用扩展",
			mcp: "调用 MCP",
			skill: "读取 Skill",
			script: "运行 Skill 脚本",
		},
	},
	en: {
		source: { local: "Local", cloud: "Cloud" },
		verbs: {
			readFile: "Read file",
			writeFile: "Write file",
			editFile: "Edit file",
			list: "List directory",
			glob: "Find files",
			grep: "Search text",
			search: "Search",
			runCommand: "Run command",
			catalog: "List extensions",
			extension: "Use extension",
			mcp: "Call MCP",
			skill: "Read Skill",
			script: "Run Skill script",
		},
	},
};

export default toolSummaryStrings;
export { toolSummaryStrings };
