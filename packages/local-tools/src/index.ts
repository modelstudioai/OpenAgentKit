import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { Folder, fileTools } from "./files.js";
import { Ledger } from "./ledger.js";
import { McpInventory } from "./mcp.js";
import { shellTool } from "./process.js";
import { discoverSkills } from "./skills.js";
import {
	type Action,
	type DiscoveryIssue,
	failure,
	LocalError,
	type LocalToolsOptions,
	message,
	Privacy,
	type ReportIssue,
	type Tool,
} from "./tools.js";

export type { LocalToolsOptions } from "./tools.js";

const identifier = z.string().min(1).max(512);
const requestSchema = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("list") }),
	z.strictObject({
		op: z.literal("bind"),
		sessionId: identifier,
		ids: z.array(identifier).min(1).max(256),
		automatic: z.boolean(),
	}),
	z.strictObject({
		op: z.literal("execute"),
		sessionId: identifier,
		approved: z.boolean(),
		call: z.strictObject({
			request_event_id: identifier,
			call_id: identifier,
			session_thread_id: identifier.optional(),
			name: z
				.string()
				.max(64)
				.regex(/^kit_local_[\w-]+$/),
			arguments: z.record(z.string(), z.unknown()),
		}),
	}),
	z.strictObject({ op: z.literal("cancel") }),
	z.strictObject({ op: z.literal("disconnect") }),
]);

type Input = z.infer<typeof requestSchema>;
type Binding = { sessionId: string; automatic: boolean; actions: Map<string, Action> };

export interface LocalTools {
	request(input: unknown): Promise<unknown>;
	close(): Promise<void>;
}

function parseRequest(raw: unknown) {
	const parsed = requestSchema.safeParse(raw);
	if (!parsed.success) throw new LocalError("本地工具请求无效。");
	return parsed.data;
}

export async function createLocalTools(options: LocalToolsOptions): Promise<LocalTools> {
	const workspace = await realpath(options.workspace).catch(() => {
		throw new LocalError("请选择可访问的本机工作区目录。");
	});
	if (!(await stat(workspace)).isDirectory()) throw new LocalError("请选择可访问的本机工作区目录。");
	const home = homedir();
	const origin = options.serverOrigin ? new URL(options.serverOrigin).origin : "local";
	const stateDir = resolve(options.stateDir ?? join(home, ".openagentkit", "local-tools"));
	const config = options.mcpConfig
		? await realpath(options.mcpConfig).catch(() => resolve(options.mcpConfig ?? ""))
		: undefined;
	const manual = options.skillsDir ? resolve(options.skillsDir) : undefined;
	const denied = config ? [stateDir, config] : [stateDir];
	const privacy = new Privacy([...denied, ...(manual ? [manual] : []), workspace, home]);
	const ledger = new Ledger(stateDir, origin);
	const mcp = new McpInventory();
	const catalog = new Map<string, Tool>();
	let binding: Binding | undefined;
	let current: AbortController | undefined;
	let closed = false;

	async function list(signal: AbortSignal) {
		binding = undefined;
		catalog.clear();
		await mcp.close();
		const diagnostics: string[] = [];
		const issues: DiscoveryIssue[] = [];
		// 两份清单由同一处同步写入，兼容旧客户端的诊断文案和并发发现顺序。
		const report: ReportIssue = (code, diagnostic, name) => {
			const safeName = name && basename(privacy.clean(name, 180).replaceAll("\\", "/"));
			diagnostics.push(diagnostic);
			issues.push(safeName ? { code, name: safeName } : { code });
		};
		const tools = [...fileTools(new Folder(workspace, denied)), shellTool(workspace)];
		if (config) {
			try {
				tools.push(...(await mcp.list(config, workspace, privacy, report, signal)));
			} catch {
				report("mcpConfig", "无法导入 MCP 配置，请检查 JSON 或 TOML 文件。");
			}
		}
		tools.push(...(await discoverSkills(workspace, manual, denied, privacy, report)));
		signal.throwIfAborted();
		for (const tool of tools) catalog.set(tool.id, tool);
		return {
			workspace: basename(workspace),
			diagnostics,
			issues,
			tools: [...catalog.values()].map(({ actions, ...summary }) => ({
				...summary,
				functionNames: actions.map((a) => a.spec.name),
				confirmation: actions.some((a) => a.confirmation),
			})),
		};
	}

	function bind({ sessionId, ids, automatic }: Extract<Input, { op: "bind" }>) {
		binding = undefined;
		const actions = new Map<string, Action>();
		for (const id of ids) {
			const tool = catalog.get(id);
			if (!tool) throw new LocalError("本机工具已变化，请重新连接。");
			for (const a of tool.actions) actions.set(a.spec.name, a);
		}
		binding = { sessionId, actions, automatic };
		const selected = [...actions.values()];
		return {
			tools: selected.map((a) => a.spec),
			confirm: selected.filter((a) => a.confirmation).map((a) => a.spec.name),
		};
	}

	async function execute({ sessionId, call, approved }: Extract<Input, { op: "execute" }>, signal: AbortSignal) {
		const action = binding?.actions.get(call.name);
		if (!binding || sessionId !== binding.sessionId || !action) return failure("该会话未授权此工具。");
		if (action.confirmation && !binding.automatic && !approved) return failure("本次操作需要用户确认。");
		return ledger.once(
			sessionId,
			call,
			async () => {
				try {
					const result = await action.run(call.arguments, signal);
					signal.throwIfAborted();
					return { ...result, output: privacy.clean(result.output) };
				} catch (error) {
					return failure(signal.aborted ? "操作取消或超时，请核对本机结果。" : message(error));
				}
			},
			signal,
		);
	}

	async function close() {
		closed = true;
		current?.abort();
		binding = undefined;
		catalog.clear();
		await mcp.close();
	}

	async function request(raw: unknown) {
		const input = parseRequest(raw);
		if (input.op === "disconnect") {
			await close();
			return null;
		}
		if (closed) throw new LocalError("本机连接已关闭。");
		if (input.op === "cancel") {
			current?.abort();
			return null;
		}
		if (current) throw new LocalError("本机操作进行中，请稍后重试。");
		if (input.op === "bind") return bind(input);
		current = new AbortController();
		const signal = AbortSignal.any([current.signal, AbortSignal.timeout(60000)]);
		try {
			if (input.op === "list") return await list(signal);
			return await execute(input, signal);
		} catch (error) {
			throw new LocalError(message(error));
		} finally {
			current = undefined;
		}
	}

	return { request, close };
}
