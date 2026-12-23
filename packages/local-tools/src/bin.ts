#!/usr/bin/env node
import { parseArgs } from "node:util";
import { startLoopback } from "./loopback.js";
import { LocalError } from "./tools.js";

const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
const english = /^en(?:$|[-_.@])/i.test(locale);
const directory = english ? "directory" : "目录";
const warning = english
	? "Only explicitly supplied MCP configurations are read. Tool discovery runs their local commands. Use trusted configurations only."
	: "仅读取显式指定的 MCP 配置。工具发现会启动其中的本地命令，请仅导入可信配置。";
const usage = `kit-local-tools start --origin <WebUI Origin> --workspace <${directory}>
  [--port 47329] [--mcp-config <${english ? "JSON or TOML" : "JSON 或 TOML"}>] [--skills-dir <${directory}>]
  [--server-origin <Kit Server Origin>]

${warning}
`;

async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			help: { type: "boolean", short: "h" },
			origin: { type: "string" },
			workspace: { type: "string" },
			port: { type: "string", default: "47329" },
			"server-origin": { type: "string" },
			"mcp-config": { type: "string" },
			"skills-dir": { type: "string" },
		},
	});
	if (values.help) return process.stdout.write(usage);
	const port = Number(values.port);
	if (
		positionals.length !== 1 ||
		positionals[0] !== "start" ||
		!values.origin ||
		!values.workspace ||
		!Number.isInteger(port) ||
		port < 1 ||
		port > 65535
	) {
		process.exitCode = 1;
		return process.stderr.write(usage);
	}
	const service = await startLoopback({
		port,
		origin: values.origin,
		workspace: values.workspace,
		mcpConfig: values["mcp-config"],
		skillsDir: values["skills-dir"],
		serverOrigin: values["server-origin"],
		onCode(code, port) {
			const address = `http://127.0.0.1:${port}`;
			process.stdout.write(
				english
					? `Local address ${address}\nConnection code ${code} (valid for 5 minutes, do not share)\n`
					: `本机连接地址 ${address}\n连接码 ${code}（5 分钟内有效，请勿转发）\n`,
			);
		},
	});
	const shutdown = () => void service.close();
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
}

main().catch((error) => {
	const fallback = english
		? "Unable to start. Check the WebUI origin, workspace permissions and port. Run with --help for usage."
		: "无法启动，请检查参数、目录权限和端口占用，使用 --help 查看用法。";
	process.stderr.write(`${!english && error instanceof LocalError ? error.message : fallback}\n`);
	process.exitCode = 1;
});
