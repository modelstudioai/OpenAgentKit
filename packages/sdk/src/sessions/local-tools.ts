import { z } from "zod";
import {
	KitError,
	type LocalToolCall,
	LocalToolDefinitionSchema,
	type LocalToolOutput,
	type LocalToolState,
} from "../protocol/index.ts";
import type { KitClient } from "../providers/kit/client.ts";
import { createObservable } from "../state.ts";

const catalog = z.object({
	workspace: z.string(),
	tools: z.array(
		z.object({
			id: z.string(),
			label: z.string(),
			description: z.string(),
			kind: z.enum(["file", "shell", "mcp", "skill"]),
			functionNames: z.array(z.string()).optional(),
			interpreter: z.enum(["/bin/sh", "PowerShell"]).optional(),
			source: z.enum(["user", "project", "manual"]).optional(),
			directory: z.enum([".agents", ".codex", ".claude"]).optional(),
			title: z.string().optional(),
			summary: z.string().optional(),
			confirmation: z.boolean(),
		}),
	),
	diagnostics: z.array(z.string()).default([]),
	issues: z
		.array(
			z.object({
				code: z.enum(["mcpConfig", "mcpUnavailable", "skillDirectory", "skillUnreadable"]),
				name: z.string().optional(),
			}),
		)
		.optional(),
});
const binding = z.object({
	tools: z.array(LocalToolDefinitionSchema).min(1),
	confirm: z.array(z.string()),
});
const execution = z.object({ output: z.string(), is_error: z.boolean() });

export interface LocalToolsState extends z.infer<typeof catalog> {
	connected: boolean;
	enabled: boolean;
	registered: boolean;
	preset: boolean;
	ids: string[];
	automatic: boolean;
	busy: boolean;
	running?: string;
	pending?: LocalToolCall;
	error?: string;
	/** 显示层按稳定标识翻译，不能把连接异常原文或工具参数用作界面文案。 */
	errorCode?: keyof typeof localErrors;
}

type Client = Pick<KitClient, "supports" | "localTools" | "updateLocalTools" | "submitLocalToolOutput">;
type Host = { request(input: unknown): Promise<unknown> };

function empty(): LocalToolsState {
	return {
		connected: false,
		workspace: "",
		tools: [],
		diagnostics: [],
		enabled: false,
		registered: false,
		preset: false,
		ids: [],
		automatic: false,
		busy: false,
	};
}

// JSON 对象键顺序在 Provider 往返后可能变化。确认时同时核对请求事件、参数和线程。
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
			: v,
	);
}
function sameTools(a: LocalToolState["tools"], b: LocalToolState["tools"]) {
	return a.length === b.length && a.every((tool) => canonical(tool) === canonical(b.find((t) => t.name === tool.name)));
}
function key(c: LocalToolCall) {
	return JSON.stringify([c.session_thread_id, c.request_event_id, c.call_id]);
}
const localErrors = {
	failed: "本机操作失败，请检查连接与授权。",
	unsupported: "当前会话不支持添加本地工具。请使用由新版 Kit 发布的智能体开启新会话。",
	remote: "无法确认远程会话的本地工具状态，请重新检查。",
	changed: "远程工具清单已变更，请重新连接。",
	stale: "本次调用已失效，请重新核对。",
	receipt: "回填状态待核对，请检查后重试。",
	execution: "执行结果未知，请检查本机结果，避免重复执行。",
};

class LocalToolError extends Error {
	constructor(readonly code: keyof typeof localErrors) {
		super(localErrors[code]);
	}
}

function failure(error: unknown) {
	const errorCode =
		error instanceof LocalToolError
			? error.code
			: error instanceof KitError
				? error.messageKey === "serverErrors.localToolsUnsupported"
					? "unsupported"
					: "remote"
				: "failed";
	return { errorCode, error: localErrors[errorCode] } as const;
}

const dispatch = z.strictObject({ name: z.string(), arguments: z.record(z.string(), z.unknown()) });
type Result = z.infer<typeof execution>;

// Kit 发布新 Agent 时自动注册两项入口。目录只含本次勾选的声明。
function resolveCall(call: LocalToolCall, tools: LocalToolState["tools"], preset: boolean): LocalToolCall | Result {
	if (preset && call.name === "kit_local_catalog") {
		const output = JSON.stringify({ tools });
		return output.length <= 131072
			? { output, is_error: false }
			: { output: "本机工具清单过大，请减少选择项。", is_error: true };
	}
	let target = call;
	if (preset) {
		const args = dispatch.safeParse(call.arguments);
		if (call.name !== "kit_local_call" || !args.success)
			return { output: "请按本机清单提供工具名和参数对象。", is_error: true };
		target = { ...call, ...args.data };
	}
	if (!tools.some((tool) => tool.name === target.name)) return { output: "当前会话未授权该本机工具。", is_error: true };
	return target;
}

function withIdentity(call: LocalToolCall, value: Result) {
	const { call_id, request_event_id, session_thread_id } = call;
	return { call_id, request_event_id, session_thread_id, ...value };
}

/** 当前打开的会话独占本机连接。历史和 SSE 只触发核验，真正可执行的调用必须来自服务端待办。 */
export function createLocalToolsController(client: Client, host: Host) {
	const store = createObservable(empty());
	const state = store.getSnapshot;
	const set = (change: Partial<LocalToolsState>) => store.set({ ...state(), ...change });
	let sessionId: string | undefined;
	let generation = new AbortController();
	let hostOpen = false;
	let active: z.infer<typeof binding> | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let reading = false;
	let stopped = false;
	let waitingChecks = 0;
	let retryResult: { call: LocalToolCall; result: LocalToolOutput } | undefined;
	const sent = new Set<string>();

	function invalidate() {
		generation.abort();
		generation = new AbortController();
		clearTimeout(timer);
		reading = false;
		waitingChecks = 0;
	}
	function disconnect() {
		invalidate();
		stopped = false;
		if (hostOpen) void host.request({ op: "disconnect" }).catch(() => {});
		hostOpen = false;
		active = undefined;
		sent.clear();
		retryResult = undefined;
		store.set({ ...empty(), registered: !state().preset && state().registered, preset: state().preset });
	}
	function select(id?: string) {
		if (sessionId === id) return;
		disconnect();
		sessionId = id;
		set({ registered: false, preset: false });
		if (id && client.supports("localTools")) refresh();
	}

	async function configure(task: (signal: AbortSignal) => Promise<void>) {
		if (state().busy) throw new Error("本地工具操作进行中");
		invalidate();
		const { signal } = generation;
		set({ busy: true, pending: undefined, error: undefined, errorCode: undefined });
		try {
			await task(signal);
			signal.throwIfAborted();
		} catch (error) {
			if (!signal.aborted) {
				active = undefined;
				set({ ...failure(error), enabled: false, automatic: false });
			}
			throw error;
		} finally {
			if (!signal.aborted) set({ busy: false });
		}
	}
	async function connect() {
		await configure(async (signal) => {
			hostOpen = true;
			active = undefined;
			set({ enabled: false, connected: false, automatic: false, ids: [] });
			const list = catalog.parse(await host.request({ op: "list" }));
			signal.throwIfAborted();
			set({ ...list, connected: true });
		});
	}

	async function bind(id: string, ids: string[], automatic: boolean, signal: AbortSignal) {
		const next = binding.parse(await host.request({ op: "bind", sessionId: id, ids, automatic }));
		signal.throwIfAborted();
		const current = await client.localTools(id, signal);
		signal.throwIfAborted();
		if (current.mode === "preset") {
			active = next;
			set({ registered: true, preset: true });
			return;
		}
		// 允许重新连接有待办的会话，但不得为了恢复覆盖正在运行的工具快照。
		const remote = sameTools(next.tools, current.tools)
			? current
			: await client.updateLocalTools(id, { tools: next.tools }, signal);
		signal.throwIfAborted();
		if (!sameTools(next.tools, remote.tools)) throw new LocalToolError("changed");
		active = next;
		set({ registered: true, preset: false });
	}
	async function enable(ids: string[], automatic: boolean) {
		if (!state().connected || !ids.length) throw new Error("请连接本机并选择工具");
		const selected = [...new Set(ids)];
		await configure(async (signal) => {
			if (sessionId) await bind(sessionId, selected, automatic, signal);
			signal.throwIfAborted();
			stopped = false;
			set({ enabled: true, ids: selected, automatic });
		});
		refresh();
	}
	async function beforeSend(id: string) {
		if (state().busy) throw new Error("请等待本地工具就绪");
		if (!sessionId && state().enabled) {
			sessionId = id;
			await enable(state().ids, state().automatic);
		} else if (sessionId && id !== sessionId) {
			throw new Error("会话已切换");
		}
		if (state().registered && !active) throw new Error("请重新连接本地工具或移除本会话的注册");
		stopped = false;
		waitingChecks = 0;
	}
	async function disable() {
		await configure(async (signal) => {
			if (sessionId && !state().preset) {
				const result = await client.updateLocalTools(sessionId, { tools: [] }, signal);
				signal.throwIfAborted();
				if (result.tools.length) throw new LocalToolError("remote");
			}
			set({ registered: false });
		});
		disconnect();
	}

	async function submit(id: string, call: LocalToolCall, result: LocalToolOutput, signal: AbortSignal) {
		retryResult = { call, result };
		await client.submitLocalToolOutput(id, result, signal);
		signal.throwIfAborted();
		sent.add(key(call));
		retryResult = undefined;
	}
	async function execute(id: string, call: LocalToolCall, signal: AbortSignal, decision?: boolean) {
		set({ busy: true, running: call.name, pending: undefined });
		const value =
			decision === false
				? { output: "用户拒绝了本机工具调用", is_error: true }
				: execution.parse(await host.request({ op: "execute", sessionId: id, call, approved: decision === true }));
		signal.throwIfAborted();
		await submit(id, call, withIdentity(call, value), signal);
	}

	function verifyRegistration(remote: LocalToolState) {
		const preset = remote.mode === "preset";
		const changed = preset !== state().preset;
		set({ preset, registered: preset ? Boolean(active || remote.pending.length) : remote.tools.length > 0 });
		if (!active || !state().enabled) return;
		if (!changed && (preset || sameTools(active.tools, remote.tools))) return active;
		disconnect();
		set(failure(new LocalToolError("changed")));
	}

	function nextCall(remote: LocalToolState, tools: LocalToolState["tools"]) {
		const raw = remote.pending.find((item) => !sent.has(key(item)));
		if (!raw) return;
		const target = resolveCall(raw, tools, remote.mode === "preset");
		if ("output" in target) return { call: raw, value: target };
		return { call: target };
	}

	async function processNext(
		id: string,
		remote: LocalToolState,
		signal: AbortSignal,
		decision?: boolean,
		retry?: boolean,
	) {
		const registered = verifyRegistration(remote);
		if (!registered) return;
		const next = nextCall(remote, registered.tools);
		const call = next?.call;
		if (retryResult) {
			const saved = retryResult;
			if (canonical(call) === canonical(saved.call)) {
				if (retry) await submit(id, saved.call, saved.result, signal);
				return;
			}
			if (remote.pending.some((item) => key(item) === key(saved.call))) throw new LocalToolError("stale");
			retryResult = undefined;
		}
		await routeCall(id, registered.confirm, next, signal, decision);
	}

	async function routeCall(
		id: string,
		confirm: string[],
		next: ReturnType<typeof nextCall>,
		signal: AbortSignal,
		decision?: boolean,
	) {
		const call = next?.call;
		if (decision !== undefined && canonical(state().pending) !== canonical(call)) {
			throw new LocalToolError("stale");
		}
		if (!call) return set({ pending: undefined });
		if (next.value) return submit(id, call, withIdentity(call, next.value), signal);
		if (confirm.includes(call.name) && !state().automatic && decision === undefined) {
			set({ pending: call });
			return;
		}
		await execute(id, call, signal, decision);
	}

	function afterCheck(submitted: boolean) {
		reading = false;
		set({ busy: false, running: undefined });
		if (state().pending || state().error) return;
		// 清单回填也会立即触发下一次 Function 调用，SSE 可能早于回填响应到达。
		if (active) timer = setTimeout(refresh, submitted ? 500 : 5000);
		// 首次查询可能早于 requires_action 或分页历史。只在等候期间做有限的只读补查。
		else if (waitingChecks && state().preset && !state().registered) {
			timer = setTimeout(refresh, 500 * 2 ** (3 - waitingChecks));
			waitingChecks--;
		}
	}
	function failedCheck(error: unknown) {
		const reason = retryResult
			? new LocalToolError("receipt")
			: state().running
				? new LocalToolError("execution")
				: error;
		if (state().running && !retryResult) disconnect();
		set({ ...failure(reason), pending: undefined, automatic: false });
	}
	async function check(decision?: boolean, retry = false) {
		const id = sessionId;
		if (!id || stopped || reading || state().busy || (state().error && !retry)) return;
		const { signal } = generation;
		reading = true;
		const sentBefore = sent.size;
		clearTimeout(timer);
		if (decision !== undefined || retry) set({ busy: true, error: undefined, errorCode: undefined });
		try {
			const remote = await client.localTools(id, signal);
			signal.throwIfAborted();
			await processNext(id, remote, signal, decision, retry);
		} catch (error) {
			if (!signal.aborted) failedCheck(error);
		} finally {
			if (!signal.aborted) afterCheck(sent.size > sentBefore);
		}
	}
	function refresh(requiresAction = false) {
		if (requiresAction && !active && !stopped) waitingChecks = 3;
		if (!state().pending) void check();
	}
	function reconcileStop(remote: LocalToolState) {
		const current = verifyRegistration(remote);
		if (!current) return;
		const saved = retryResult;
		if (saved && remote.pending.some((item) => key(item) === key(saved.call))) {
			set(failure(new LocalToolError("receipt")));
			return;
		}
		retryResult = undefined;
		const next = nextCall(remote, current.tools);
		if (!next) set({ pending: undefined });
		else if (canonical(next.call) !== canonical(state().pending)) {
			set({ pending: undefined, ...failure(new LocalToolError("stale")) });
		}
	}
	async function recoverStop(signal: AbortSignal) {
		// 远端可能已收到中断但丢失响应。只查状态，不派发、不重交结果。
		set({ automatic: false, running: undefined });
		if (!sessionId || (!active && !state().registered)) return;
		try {
			const remote = await client.localTools(sessionId, signal);
			if (!signal.aborted) reconcileStop(remote);
		} catch {
			if (!signal.aborted) set({ ...failure(new LocalToolError("remote")), pending: undefined });
		}
	}
	function completeStop() {
		retryResult = undefined;
		set({
			busy: false,
			running: undefined,
			pending: undefined,
			registered: state().preset ? Boolean(active) : state().registered,
			...(state().errorCode === "receipt" ? { error: undefined, errorCode: undefined } : {}),
		});
	}
	function executionUnknown(interrupted: boolean) {
		disconnect();
		set({
			...failure(new LocalToolError("execution")),
			registered: state().registered || !interrupted,
		});
	}
	async function interruptBoth(interrupt?: () => Promise<void>) {
		const [remote, local] = await Promise.allSettled([
			Promise.resolve().then(interrupt),
			hostOpen ? host.request({ op: "cancel" }) : undefined,
		]);
		return { interrupted: remote.status === "fulfilled", canceled: local.status === "fulfilled" };
	}
	async function cancel(interrupt?: () => Promise<void>) {
		if (stopped) return;
		stopped = true;
		invalidate();
		const { signal } = generation;
		const running = state().running;
		set({ busy: true });
		// 先封住旧一轮的执行和回填。中断未确认前保留审批卡，禁止再次决策。
		const { interrupted, canceled } = await interruptBoth(interrupt);
		if (signal.aborted) return;
		if (interrupted && canceled) return completeStop();
		if (!canceled || (running && !retryResult)) {
			executionUnknown(interrupted);
		} else {
			await recoverStop(signal);
			if (signal.aborted) return;
			stopped = false;
			set({ busy: false });
		}
		throw new Error("无法确认停止结果");
	}

	return {
		getSnapshot: store.getSnapshot,
		subscribe: store.subscribe,
		connect,
		enable,
		beforeSend,
		select,
		refresh,
		decide: async (allow: boolean) => {
			if (state().pending) await check(allow);
		},
		retry: () => check(undefined, true),
		cancel,
		disable,
		disconnect,
		dispose: disconnect,
	};
}
