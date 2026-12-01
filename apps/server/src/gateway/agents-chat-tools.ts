import { resolve } from "node:path";
import type { LocalWorkspaceSelection } from "@openagentkit/sdk/protocol";
import { z } from "zod";
import { GatewaySendRejectedError } from "./send-rejection.ts";

export const localToolPrefix = "local_";
const localToolPrefixes = [localToolPrefix, "kit_local_"] as const;

export function localToolName(alias: string): string | undefined {
	const prefix = localToolPrefixes.find((prefix) => alias.startsWith(prefix));
	return prefix === undefined ? undefined : alias.slice(prefix.length);
}

export type AgentsFunctionDefinition = {
	type: "function";
	name: string;
	description: string;
	parameters: object;
};

export type AgentsSessionTools = {
	definitions: readonly AgentsFunctionDefinition[];
	root: string;
	writableRoots?: readonly string[];
};

export type MaLocalWorkspace = Pick<AgentsSessionTools, "root" | "writableRoots"> & {
	selection?: LocalWorkspaceSelection;
};

/** 原生 MA 在会话级 function 的 description 中接收当前授权目录和参数用法。 */
export function maWorkspaceTools(definitions: readonly AgentsFunctionDefinition[], workspace?: MaLocalWorkspace) {
	if (!workspace) return definitions;
	const { root, writableRoots, selection } = workspace;
	const selected = JSON.stringify(resolve(root, selection?.path ?? "."));
	const readGuidance = selection
		? `用户在界面选定了本机${selection.kind === "file" ? "文件" : "目录"} ${selected}。这已明确指定本机范围，询问当前文件或目录时直接使用本机工具。点号（.）和相对路径跟随当前选择。`
		: `用户明确要求查看本机内容时，点号（.）和相对路径从授权目录 ${selected} 开始。`;
	return definitions.map((definition) => {
		let guidance = readGuidance;
		if (definition.name === "local_write" || definition.name === "local_edit") {
			guidance = `相对路径从 ${JSON.stringify(root)} 开始，可写目录为 ${JSON.stringify(writableRoots ?? [])}。`;
		} else if (definition.name === "local_bash") {
			guidance = `在选定的项目目录 ${selected} 启动本机项目时调用此工具，cwd 默认为 "."。启动开发服务请传 run_in_background: true，使用结果中的 url 访问项目，使用 action=list、logs 或 stop 管理任务。`;
		}
		return { ...definition, description: `${definition.description}\n${guidance}` };
	});
}

export function workspaceInstructions(
	local: AgentsSessionTools,
	selection: LocalWorkspaceSelection | undefined,
	original: string | null | undefined,
) {
	const initialPath = JSON.stringify(resolve(local.root, selection?.path ?? "."));
	const lines = [
		selection
			? "用户在界面选定文件或目录，即已明确指定本机读取范围。用户询问当前目录或文件而未说明环境时，直接使用本机只读工具查看当前选择。"
			: "用户没有选择工作区时，仅在明确要求查看本机文件时使用本机只读工具。文件所在环境不明确时，先询问用户。",
		"本机只读工具包括 local_glob（列文件）、local_grep（搜索内容）和 local_read（读取文本）。用户明确指定远端或沙箱文件时，使用沙箱工具。",
		selection?.kind === "file"
			? `建会话时选中的本机文件为 ${initialPath}。只读工具的 path 传 "." 即指向这个文件，读取范围仅限该文件。`
			: `建会话时的本机读取目录为 ${initialPath}，只读工具的相对路径从当前目录 "." 开始。列文件用 local_glob({"path":".","pattern":"**/*"})，再将返回的路径传给 local_read。`,
		"如果用户重新选择工作区，只读工具的相对路径和点号跟随当前选择。",
	];
	if (local.writableRoots?.length) {
		lines.push(
			`local_write 和 local_edit 的相对路径以 ${JSON.stringify(local.root)} 为起点，可写目录为 ${JSON.stringify(local.writableRoots)}。`,
		);
	}
	if (local.definitions.some(({ name }) => name === "local_bash")) {
		lines.push(
			`要在选中的本机项目运行命令，使用 local_bash。建会话时所选目录为 ${initialPath}，cwd 默认 "."，相对路径从当前选择的目录开始。每条命令均需成员确认。`,
			"启动 pnpm dev 等开发服务时，传 run_in_background: true。使用任务返回的 url 访问项目。如果尚无 url，用 action=list 复查状态；用 action=logs 和 job_id 查看启动日志，或用 action=stop 和 job_id 停止任务。",
		);
	}
	if (original) lines.unshift(original, "");
	return lines.join("\n");
}

const functionTool = z.strictObject({
	type: z.literal("function"),
	name: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
	description: z.string().min(1),
	parameters: z.looseObject({ type: z.literal("object") }),
});
const mcpTransport = z.discriminatedUnion("type", [
	z.strictObject({
		type: z.literal("http"),
		server_url: z.string().min(1),
		headers: z.record(z.string(), z.string()).nullish(),
		authorization: z.string().nullish(),
	}),
	z.strictObject({
		type: z.literal("stdio"),
		command: z.string().min(1),
		cwd: z.string().min(1),
		args: z
			.array(z.string())
			.nullish()
			.transform((value) => value ?? undefined),
	}),
]);
const configuredTools = z.array(
	z.discriminatedUnion("type", [
		functionTool,
		z.strictObject({ type: z.literal("web_search") }),
		z.strictObject({
			type: z.literal("mcp"),
			server_label: z.string().min(1),
			transport: mcpTransport,
			allowed_tools: z.array(z.string()).nullish(),
			connection_origin: z
				.enum(["service", "environment"])
				.nullish()
				.transform((value) => value ?? undefined),
			required: z
				.boolean()
				.nullish()
				.transform((value) => value ?? undefined),
		}),
	]),
);

export function sessionToolOverride(
	saved: unknown[] | null | undefined,
	local: readonly AgentsFunctionDefinition[] | undefined,
) {
	if (!local?.length) {
		if (saved?.length) throw new GatewaySendRejectedError(409);
		return saved == null ? [] : undefined;
	}
	const parsed = configuredTools.safeParse(saved ?? []);
	if (!parsed.success) throw new GatewaySendRejectedError(409, "Agent 的工具配置无法继承到会话");
	const localNames = new Set(local.map(({ name }) => name));
	for (const tool of parsed.data) {
		if (tool.type === "function" && localNames.has(tool.name)) {
			throw new GatewaySendRejectedError(409, `Agent 已配置同名工具 ${tool.name}`);
		}
	}
	return [...parsed.data, ...local];
}

const metadataSchema = z.object({ kit_local_tools: z.unknown().optional() });
const environmentSchema = z.object({ type: z.string() });
const registeredNameList = z.array(functionTool.shape.name.refine((name) => localToolName(name) !== undefined)).max(32);

function parseLocalNames(value: unknown): ReadonlySet<string> {
	if (typeof value !== "string" || value.length > 512) return new Set();
	try {
		const parsed = registeredNameList.safeParse(JSON.parse(value));
		if (parsed.success) return new Set(parsed.data);
	} catch {
		// 无法确认注册名单时，不能退回旧会话的同名工具。
	}
	return new Set();
}

export function explicitLocalToolRegistrations(metadata: unknown): ReadonlySet<string> | undefined {
	const scoped = metadataSchema.safeParse(metadata);
	if (scoped.success && scoped.data.kit_local_tools !== undefined) return parseLocalNames(scoped.data.kit_local_tools);
}

/** 缺省仅用于旧会话。托管会话必须能证明由 Kit 登记过该别名。 */
export function localToolRegistrations(
	metadata: unknown,
	environment: unknown,
	registered: ReadonlySet<string> | undefined,
): ReadonlySet<string> | undefined {
	const explicit = explicitLocalToolRegistrations(metadata);
	if (explicit) return explicit;
	const env = environmentSchema.safeParse(environment);
	if (environment != null && (!env.success || env.data.type !== "none")) return new Set();
	if (registered && [...registered].some((name) => localToolName(name) !== undefined)) return new Set();
	return undefined;
}
