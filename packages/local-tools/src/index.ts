import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { authorizeAction, type Binding, bindTools } from "./binding.js";
import { createCatalog } from "./catalog.js";
import { Ledger } from "./ledger.js";
import { failure, LocalError, type LocalToolsOptions, message, Privacy } from "./tools.js";
import { TurnWrites, writeTargetSchema } from "./write-target.js";

export type { LocalToolsOptions, Tool } from "./tools.js";

const identifier = z.string().min(1).max(512);
const callIdentity = z.strictObject({
	request_event_id: identifier,
	call_id: identifier,
	session_thread_id: identifier.optional(),
});
const target = z.strictObject({
	sessionId: identifier,
	bindingId: identifier,
	turnEventId: identifier,
	call: callIdentity.optional(),
});
type Target = z.infer<typeof target>;

function matches(owner: Target | undefined, requested: Target) {
	if (
		!owner ||
		requested.bindingId !== owner.bindingId ||
		requested.sessionId !== owner.sessionId ||
		requested.turnEventId !== owner.turnEventId
	)
		return false;
	const call = requested.call;
	return (
		!call ||
		(call.request_event_id === owner.call?.request_event_id &&
			call.call_id === owner.call.call_id &&
			(call.session_thread_id ?? "thrd_main") === (owner.call.session_thread_id ?? "thrd_main"))
	);
}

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
		bindingId: identifier,
		turnEventId: identifier.optional(),
		writeTarget: writeTargetSchema.optional(),
		approved: z.boolean(),
		call: callIdentity.extend({
			name: z
				.string()
				.max(64)
				.regex(/^kit_local_[\w-]+$/),
			arguments: z.record(z.string(), z.unknown()),
		}),
	}),
	z.strictObject({ op: z.literal("cancel"), target: target.optional() }),
	z.strictObject({ op: z.literal("disconnect") }),
]);

type Input = z.infer<typeof requestSchema>;

export interface LocalTools {
	request(input: unknown): Promise<unknown>;
	close(): Promise<void>;
}

function parseRequest(raw: unknown) {
	const parsed = requestSchema.safeParse(raw);
	if (!parsed.success) {
		if (parsed.error.issues.some((issue) => issue.path[0] === "bindingId"))
			throw new LocalError("本地工具请求无效，缺少有效的授权标识。请升级 Kit 网页或桌面端并重新授权。");
		throw new LocalError("本地工具请求无效。");
	}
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
	const catalog = createCatalog({
		workspace,
		hostTools: options.hostTools,
		mcpConfig: config,
		skillsDir: manual,
		denied,
		privacy,
	});
	let binding: Binding | undefined;
	let writes = new TurnWrites();
	let current: { controller: AbortController; owner?: Target } | undefined;
	let delegated: { owner: Target; cancel: () => void } | undefined;
	let closed = false;

	async function execute(input: Extract<Input, { op: "execute" }>, signal: AbortSignal, owner?: Target) {
		const { sessionId, bindingId, call, approved } = input;
		// 迟到的请求不能借用新绑定，也不能读取旧回执。换绑不改变同一次调用的去重身份。
		if (bindingId !== binding?.bindingId) throw new LocalError("本机工具绑定已失效，请重新核对。");
		const action = authorizeAction(binding, sessionId, call.name, approved);
		if ("is_error" in action) return action;
		const denied = writes.check(input);
		if (denied) return denied;
		return writes.run(
			input.turnEventId,
			call,
			(run) => ledger.once(sessionId, call, run, signal),
			async () => {
				try {
					const result = await action.run(call.arguments, signal);
					signal.throwIfAborted();
					// 只有实际运行过的授权动作能交接取消入口，缓存回执和后续查询不能改变任务归属。
					if (owner && result.cancel && !result.is_error) delegated = { owner, cancel: result.cancel };
					return { output: privacy.clean(result.output), is_error: result.is_error };
				} catch (error) {
					return failure(signal.aborted ? "操作取消或超时，请核对本机结果。" : message(error));
				}
			},
		);
	}

	function stopDelegated() {
		const task = delegated;
		delegated = undefined;
		task?.cancel();
	}

	function revoke() {
		stopDelegated();
		binding = undefined;
		writes = new TurnWrites();
		ledger.discardResults();
	}

	async function close() {
		closed = true;
		current?.controller.abort();
		revoke();
		await catalog.close();
	}

	function cancel(requested?: Target) {
		if (!requested) {
			// 旧客户端只能取消尚未返回的旧式调用，不能影响已绑定轮次的委派。
			if (!current?.owner) current?.controller.abort();
		} else {
			if (matches(current?.owner, requested)) current?.controller.abort();
			if (matches(delegated?.owner, requested)) stopDelegated();
		}
		return null;
	}

	function ownerOf(input: Extract<Input, { op: "execute" }>): Target | undefined {
		if (!options.hostTools || !input.turnEventId) return;
		const { sessionId, bindingId, turnEventId } = input;
		const { request_event_id, call_id, session_thread_id } = input.call;
		return { sessionId, bindingId, turnEventId, call: { request_event_id, call_id, session_thread_id } };
	}

	function bind(input: Extract<Input, { op: "bind" }>) {
		revoke();
		const next = bindTools(catalog, input);
		binding = next.binding;
		return options.hostTools ? { ...next.summary, scopedCancellation: true } : next.summary;
	}

	const timeout = options.hostTools ? 120000 : 60000;
	async function request(raw: unknown) {
		const input = parseRequest(raw);
		if (input.op === "disconnect") {
			await close();
			return null;
		}
		if (closed) throw new LocalError("本机连接已关闭。");
		if (input.op === "cancel") return cancel(input.target);
		if (current) throw new LocalError("本机操作进行中，请稍后重试。");
		if (input.op === "bind") return bind(input);
		current = { controller: new AbortController() };
		const signal = AbortSignal.any([current.controller.signal, AbortSignal.timeout(timeout)]);
		try {
			if (input.op === "list") {
				revoke();
				return await catalog.list(signal);
			}
			current.owner = ownerOf(input);
			return await execute(input, signal, current.owner);
		} catch (error) {
			throw new LocalError(message(error));
		} finally {
			current = undefined;
		}
	}

	return { request, close };
}
