import { createHmac, randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
	type BashApprovalRequest,
	type BashJobs,
	type BashOptions,
	createLocalFileTools,
	type LocalFileToolResult,
	workspaceBashAvailable,
} from "@openagentkit/collaboration-sdk/node";
import { KitError, type ToolApprovalDecision, type ToolApprovalsResponse } from "@openagentkit/sdk/protocol";
import type { AgentsChatGateway, AgentsFunctionCall, AgentsFunctionResult } from "../gateway/agents-chat.ts";
import type { AgentsToolResultStore } from "../store/agents-tool-results.ts";
import { providerResult, toolResultKey } from "./agents-local-tool-result.ts";
import { type BashOwner, createSessionBashJobs } from "./local-jobs.ts";
import type { BashDirectory } from "./local-workspaces.ts";
import type { createSessionMutations } from "./session-mutations.ts";

const toolName = "local_bash";
const revoked: AgentsFunctionResult = {
	success: false,
	error: "[permission_denied] 本机命令需要有效的成员授权和所选工作区目录",
};
const rejected: AgentsFunctionResult = { success: false, error: "[permission_denied] 用户拒绝执行本机命令" };
type Snapshot = Awaited<ReturnType<AgentsChatGateway["readRequiredActions"]>>;
type ApprovalState = ToolApprovalsResponse & { turnId?: string };
type Context = BashOwner;

function empty(): ApprovalState {
	return { requires_action: false, batch_id: null, pending_call_ids: [], requests: [] };
}
function stale() {
	return new KitError("conflict", "本机命令审批已过期或已处理，请刷新");
}
function onlyShellCalls(snapshot: Snapshot) {
	if (!snapshot.explicitLocalTools || !snapshot.registered?.has(toolName) || !snapshot.localTools?.has(toolName))
		return [];
	const counts = new Map<string, number>();
	for (const call of snapshot.calls) counts.set(call.call_id, (counts.get(call.call_id) ?? 0) + 1);
	return snapshot.calls.filter((call) => call.name === toolName && counts.get(call.call_id) === 1);
}
function sameCall(a: AgentsFunctionCall, b: AgentsFunctionCall) {
	return a.call_id === b.call_id && a.turn_id === b.turn_id && isDeepStrictEqual(a.arguments, b.arguments);
}

async function run(
	root: string,
	args: unknown,
	confirm: BashOptions["confirm"],
	signal: AbortSignal,
	jobs: BashJobs,
): Promise<LocalFileToolResult> {
	if (!workspaceBashAvailable())
		return { ok: false, error: { code: "permission_denied", message: "本机工作区命令隔离不可用" } };
	const tools = createLocalFileTools({ root, bash: { confirm, isolation: "workspace", jobs } });
	if (typeof args === "string") {
		try {
			args = JSON.parse(args);
		} catch {
			// 保留原值，由 SDK 的同一参数 Schema 返回 invalid_arguments。
		}
	}
	return tools.execute({ name: "bash", arguments: args, signal });
}

// 确认回调返回 false。SDK 在这个节点已经完成参数、目录与平台校验，尚未启动子进程。
async function preview(root: string, call: AgentsFunctionCall, signal: AbortSignal, jobs: BashJobs) {
	let request: BashApprovalRequest | undefined;
	const result = await run(
		root,
		call.arguments,
		(value) => {
			request = value;
			return false;
		},
		signal,
		jobs,
	);
	signal.throwIfAborted();
	return { request, result: providerResult(result) };
}

export function createAgentsBashApprovals({
	gateway,
	results,
	mutations,
	resolveRoot,
	resolveDirectory,
	memberActive,
}: {
	gateway: Pick<AgentsChatGateway, "readRequiredActions" | "postToolResult">;
	results: AgentsToolResultStore;
	mutations: Pick<ReturnType<typeof createSessionMutations>, "run">;
	resolveRoot(slug: string, memberId: string): string | undefined;
	resolveDirectory(ctx: Context, grantRoot: string): Promise<BashDirectory | undefined>;
	memberActive?: (memberId: string) => Promise<boolean>;
}) {
	const secret = randomBytes(32);
	const running = new Map<Context & { callId: string }, { controller: AbortController; done: Promise<unknown> }>();
	let closing = false;

	async function currentDirectory(ctx: Context) {
		if (closing) return;
		const root = resolveRoot(ctx.slug, ctx.memberId);
		return root && (await memberActive?.(ctx.memberId)) ? resolveDirectory(ctx, root) : undefined;
	}
	const jobs = createSessionBashJobs(currentDirectory);

	async function challenge(
		ctx: Context,
		call: AgentsFunctionCall,
		request: BashApprovalRequest,
		binding: BashDirectory,
	) {
		// Web 审批跨两次 SDK 调用，目录可能在用户查看与点击之间被替换。
		const directory = await lstat(request.cwd, { bigint: true }).catch(() => undefined);
		if (!directory?.isDirectory()) throw stale();
		const message = JSON.stringify([
			ctx.sessionId,
			ctx.slug,
			ctx.memberId,
			call.turn_id,
			call.call_id,
			toolName,
			binding,
			request,
			directory.dev.toString(),
			directory.ino.toString(),
		]);
		return `kit-bash-${createHmac("sha256", secret).update(message).digest("base64url")}`;
	}

	async function stillPending(ctx: Context, call: AgentsFunctionCall, signal: AbortSignal) {
		const snapshot = await gateway.readRequiredActions(ctx.sessionId, signal);
		return onlyShellCalls(snapshot).some((item) => sameCall(item, call));
	}

	async function post(ctx: Context, call: AgentsFunctionCall, result: AgentsFunctionResult, key: string) {
		try {
			await gateway.postToolResult(ctx.sessionId, call, result, key);
		} catch {
			throw new KitError("provider_error", "本机命令结果送达状态未知，请刷新查看", { retryable: false });
		}
	}

	async function approvalStatus(ctx: Context, call: AgentsFunctionCall) {
		if (!(await results.has(ctx.sessionId, toolResultKey(ctx.sessionId, call)))) return "pending";
		const processing = [...running.keys()].some(
			(entry) => entry.sessionId === ctx.sessionId && entry.callId === call.call_id,
		);
		return processing ? "submitted" : "uncertain";
	}

	async function approvals(ctx: Context, signal: AbortSignal): Promise<ApprovalState> {
		const binding = await currentDirectory(ctx);
		if (!binding) return empty();
		const calls = onlyShellCalls(await gateway.readRequiredActions(ctx.sessionId, signal));
		let uncertain: ApprovalState | undefined;
		for (const call of calls) {
			const { request } = await preview(binding.root, call, signal, jobs.forPreview(ctx, binding));
			if (!request) continue;
			const status = await approvalStatus(ctx, call);
			const batch = await challenge(ctx, call, request, binding);
			const view: ApprovalState = {
				turnId: call.turn_id,
				requires_action: true,
				batch_id: batch,
				pending_call_ids: [call.call_id],
				requests: [
					{
						batch_id: batch,
						call_id: call.call_id,
						request_event_id: null,
						name: toolName,
						arguments: request,
						tool_type: toolName,
						actionable: status === "pending",
						status,
					},
				],
			};
			if (status === "pending") return view;
			uncertain ??= view;
		}
		return uncertain ?? empty();
	}

	async function decide(ctx: Context, decision: ToolApprovalDecision, signal: AbortSignal) {
		const binding = await currentDirectory(ctx);
		if (!binding) throw stale();
		const snapshot = await gateway.readRequiredActions(ctx.sessionId, signal);
		const call = onlyShellCalls(snapshot).find((item) => item.call_id === decision.call_id);
		if (!call) throw stale();
		const key = toolResultKey(ctx.sessionId, call);
		let claimed = false;
		let validationError: unknown;
		let confirming: Promise<boolean> | undefined;
		async function confirm(request: BashApprovalRequest) {
			try {
				if (
					(await challenge(ctx, call!, request, binding!)) !== decision.batch_id ||
					!(await stillPending(ctx, call!, signal))
				)
					return false;
				if (!isDeepStrictEqual(await currentDirectory(ctx), binding)) return false;
				signal.throwIfAborted();
				claimed = await results.claim(ctx.sessionId, key);
				return (
					claimed &&
					decision.result === "allow" &&
					!signal.aborted &&
					isDeepStrictEqual(await currentDirectory(ctx), binding)
				);
			} catch (error) {
				// SDK 将确认回调异常映射为拒绝。远端状态读取失败时向 HTTP 调用方保留其安全错误。
				validationError = error;
				return false;
			}
		}
		const result = await jobs.use(ctx, binding, (scoped) =>
			run(
				binding.root,
				call.arguments,
				(request) => {
					confirming = confirm(request);
					return confirming;
				},
				signal,
				scoped,
			),
		);
		// 中止可能发生在异步数据库占位期间。等占位结论，决定是否需回填取消结果。
		await confirming;
		if (validationError) throw validationError;
		if (!claimed) throw stale();
		const check = AbortSignal.timeout(10_000);
		if (!(await stillPending(ctx, call, check))) throw stale();
		const output = decision.result === "deny" ? rejected : providerResult(result);
		await post(ctx, call, isDeepStrictEqual(await currentDirectory(ctx), binding) ? output : revoked, key);
		return { event_ids: [] };
	}

	function cancelBash(sessionId?: string) {
		const pending: Promise<unknown>[] = [];
		for (const [ctx, { controller, done }] of running) {
			if (sessionId !== undefined && ctx.sessionId !== sessionId) continue;
			controller.abort();
			pending.push(done);
		}
		return pending;
	}

	return {
		inspectJobs: jobs.inspect,
		bashEnabled(slug: string, memberId: string) {
			return resolveRoot(slug, memberId) !== undefined;
		},
		bashApprovals(sessionId: string, slug: string, memberId: string, signal = AbortSignal.timeout(10_000)) {
			return approvals({ sessionId, slug, memberId }, signal);
		},
		respondBash(sessionId: string, slug: string, memberId: string, decision: ToolApprovalDecision) {
			const ctx = { sessionId, slug, memberId, callId: decision.call_id };
			const controller = new AbortController();
			const done = mutations
				.run(sessionId, () => decide(ctx, decision, controller.signal))
				.finally(() => running.delete(ctx));
			running.set(ctx, { controller, done });
			return done;
		},
		cancelBash(sessionId: string) {
			cancelBash(sessionId);
		},
		async stopWorkspaceBash(sessionId: string) {
			const drain = Promise.allSettled(cancelBash(sessionId));
			await Promise.all([drain, jobs.stopSession(sessionId)]);
			await jobs.stopSession(sessionId);
		},
		async closeBash() {
			closing = true;
			await Promise.all([Promise.allSettled(cancelBash()), jobs.close()]);
		},
		async validateBash(ctx: Context, snapshot: Snapshot, signal: AbortSignal) {
			for (const call of onlyShellCalls(snapshot)) {
				const key = toolResultKey(ctx.sessionId, call);
				if (await results.has(ctx.sessionId, key)) continue;
				const binding = await currentDirectory(ctx);
				const validation = binding
					? await preview(binding.root, call, signal, jobs.forPreview(ctx, binding))
					: { result: revoked };
				if ("request" in validation && validation.request) continue;
				await mutations.run(ctx.sessionId, async () => {
					if (!(await stillPending(ctx, call, signal)) || !isDeepStrictEqual(await currentDirectory(ctx), binding))
						return;
					signal.throwIfAborted();
					if (await results.claim(ctx.sessionId, key)) {
						const authorized = isDeepStrictEqual(await currentDirectory(ctx), binding);
						await post(ctx, call, authorized ? validation.result : revoked, key);
					}
				});
			}
		},
	};
}
