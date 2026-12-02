import {
	createBashJobs,
	createLocalFileTools,
	type LocalFileToolCall,
	type LocalFileToolOptions,
	workspaceBashAvailable,
} from "@openagentkit/collaboration-sdk/node";
import type { LocalWorkspaceSelection } from "@openagentkit/sdk/protocol";
import { z } from "zod";
import type { AgentsFileAccess } from "../config.ts";
import type {
	AgentsChatGateway,
	AgentsFunctionCall,
	AgentsFunctionDefinition,
	AgentsFunctionResult,
} from "../gateway/agents-chat.ts";
import { localToolName, localToolPrefix } from "../gateway/agents-chat-tools.ts";
import type { AgentsToolResultStore } from "../store/agents-tool-results.ts";
import { createAgentsBashApprovals } from "./agents-bash-approvals.ts";
import { providerResult, toolResultKey } from "./agents-local-tool-result.ts";
import type { LocalWorkspaces } from "./local-workspaces.ts";
import type { createSessionMutations } from "./session-mutations.ts";

export { providerResult } from "./agents-local-tool-result.ts";

const legacyListArguments = z.strictObject({ path: z.string().optional(), cursor: z.string().optional() });

const workspaceGuidance = "使用已选工作区时，点号（.）代表所选文件或目录；读取目录中的文件使用相对于所选目录的路径。";

export function bindTools(options: LocalFileToolOptions) {
	const { definitions, execute } = createLocalFileTools(options);
	const names = new Set<string>(definitions.map(({ name }) => name));
	const toolSelectionGuidance =
		"仅在用户明确要求访问本机授权目录时使用此工具。沙箱文件和沙箱产物使用沙箱内置工具。文件所在环境不明确时，先向用户确认。";
	return {
		root: options.root,
		writableRoots: options.writableRoots,
		definitions: definitions.map(
			(definition) =>
				({
					...definition,
					type: "function",
					name: `${localToolPrefix}${definition.name}`,
					description:
						definition.name === "bash"
							? "在成员选中的本机目录执行隔离命令，或管理当前会话的后台任务。执行命令和停止任务需要成员确认。"
							: `${toolSelectionGuidance}${isWrite(definition.name) ? "" : workspaceGuidance}${definition.description}`,
				}) satisfies AgentsFunctionDefinition,
		),
		supports(name: string) {
			return names.has(name === "ls" ? "glob" : name);
		},
		execute(call: LocalFileToolCall) {
			if (call.name !== "ls") return execute(call);
			// 旧会话登记过的 ls 只接受 path 和 cursor，其余校验与错误回执由 glob 统一处理。
			const args = legacyListArguments.safeParse(call.arguments);
			return execute({
				...call,
				name: "glob",
				arguments: args.success ? { ...args.data, pattern: "**/*" } : undefined,
			});
		},
	};
}

function isWrite(name: string) {
	return name === "write" || name === "edit";
}

function callbackTarget(
	name: string,
	registered: ReadonlySet<string> | undefined,
	localTools: ReadonlySet<string> | undefined,
) {
	if (localTools === undefined) {
		if (name === "ls" && registered && !registered.has(name)) return;
		return { name, registered: registered?.has(name) ?? (name === "ls" || name === "read_local_file") };
	}
	if (!localTools.has(name) || !registered?.has(name)) return;
	const toolName = localToolName(name);
	if (toolName !== undefined) return { name: toolName, registered: true };
}

export function createAgentsLocalFileTool({
	roots,
	api = "agents",
	gateway,
	results,
	mutations,
	memberActive,
	localWorkspaces,
}: {
	localWorkspaces?: Pick<LocalWorkspaces, "execute" | "bashDirectory">;
	roots: ReadonlyMap<string, AgentsFileAccess>;
	api?: "ma" | "agents";
	gateway: Pick<AgentsChatGateway, "readRequiredActions" | "postToolResult">;
	results: AgentsToolResultStore;
	mutations: ReturnType<typeof createSessionMutations>;
	memberActive?: (memberId: string) => Promise<boolean>;
}) {
	function toolsFor(slug: string, memberId: string) {
		const access = roots.get(slug);
		const grant = access?.members?.get(memberId);
		if (!grant) return access?.shared ? bindTools({ root: access.shared }) : undefined;
		return bindTools({
			root: grant.root,
			writableRoots: grant.writableRoots,
			// 自动文件处理不能批准命令，实际命令执行由审批流程持有。
			...(grant.bash && workspaceBashAvailable()
				? { bash: { confirm: () => false, isolation: "workspace", jobs: createBashJobs() } }
				: {}),
		});
	}

	const bashApprovals = createAgentsBashApprovals({
		gateway,
		results,
		mutations,
		memberActive,
		resolveRoot(slug, memberId) {
			const access = roots.get(slug)?.members?.get(memberId);
			return access?.bash === true && workspaceBashAvailable() ? access.root : undefined;
		},
		async resolveDirectory(ctx, root) {
			return localWorkspaces?.bashDirectory(ctx.sessionId, root, ctx, api);
		},
	});

	async function executeCall(
		sessionId: string,
		call: AgentsFunctionCall,
		tools: ReturnType<typeof bindTools>,
		target: { name: string; registered: boolean },
		mutation: string | undefined,
		signal: AbortSignal,
	): Promise<AgentsFunctionResult> {
		if (!target.registered)
			return {
				success: false,
				error: `[permission_denied] ${mutation ? `${mutation}: ` : ""}当前会话未注册该本地工具`,
			};
		const input = { name: target.name, arguments: call.arguments, signal };
		const result =
			!mutation && localWorkspaces
				? await localWorkspaces.execute(sessionId, tools, input)
				: await tools.execute(input);
		return providerResult(result, mutation);
	}

	async function completeCall(
		sessionId: string,
		call: AgentsFunctionCall,
		tools: ReturnType<typeof bindTools>,
		target: { name: string; registered: boolean },
		signal: AbortSignal,
	) {
		signal.throwIfAborted();
		const key = toolResultKey(sessionId, call);
		const writes = isWrite(target.name);
		// 先登记写调用，避免回执未知或重启后重复修改文件。
		if (writes && !(await results.claim(sessionId, key))) return;
		const result = await executeCall(sessionId, call, tools, target, writes ? call.name : undefined, signal);
		if (!writes) {
			signal.throwIfAborted();
			if (!(await results.claim(sessionId, key))) return;
		}
		// POST 使用独立请求时限，已完成的写入即使断流也尝试回填。
		await gateway.postToolResult(sessionId, call, result, key);
	}

	return {
		...bashApprovals,
		forMember(slug: string, memberId: string, selection?: LocalWorkspaceSelection) {
			const tools = toolsFor(slug, memberId);
			if (!tools || selection?.kind === "directory") return tools;
			return { ...tools, definitions: tools.definitions.filter(({ name }) => name !== "local_bash") };
		},
		async fulfill(sessionId: string, slug: string, memberId: string, signal: AbortSignal) {
			const snapshot = await gateway.readRequiredActions(sessionId, signal);
			await bashApprovals.validateBash({ sessionId, slug, memberId }, snapshot, signal);
			const tools = toolsFor(slug, memberId);
			if (!tools) return;
			const { calls, registered, localTools } = snapshot;
			for (const call of calls) {
				const target = callbackTarget(call.name, registered, localTools);
				if (
					!target ||
					target.name === "bash" ||
					(target.name !== "read_local_file" && !isWrite(target.name) && !tools.supports(target.name))
				)
					continue;
				await mutations.run(sessionId, () => completeCall(sessionId, call, tools, target, signal));
			}
		},
	};
}
