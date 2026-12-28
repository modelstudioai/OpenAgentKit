import { z } from "zod";
import { directInputMatches, directParameters } from "../protocol/direct-local-tools.ts";
import {
	isDirectLocalTool,
	isLocalExtension,
	isLocalReadTool,
	KitError,
	type LocalToolCall,
	LocalToolDefinitionSchema,
	type LocalToolOutput,
	type LocalToolState,
	matchFileWrite,
	normalizeFunctionThread,
	type WriteTarget,
	WriteTargetSchema,
} from "../protocol/index.ts";
import type { KitClient } from "../providers/kit/client.ts";
import { createObservable } from "../state.ts";
import { canonical, confirmedLocalReceipt, type SavedResult, validOutputId } from "./local-receipt.ts";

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
	bindingId: z.string().min(1).max(512).regex(/^\S+$/u),
	inferredWriteProtection: z.boolean().optional(),
	scopedCancellation: z.boolean().optional(),
	tools: z.array(LocalToolDefinitionSchema).min(1),
	confirm: z.array(z.string()),
});
type Binding = z.infer<typeof binding>;
type Permission = "ask" | "turn" | "session";
type Grant = { mode: Exclude<Permission, "ask">; used: boolean };
type Decision = boolean | Grant["mode"];
type Approval = { decision: Decision; original: string };
interface TurnWrite {
	target: WriteTarget;
	path?: string;
	blocked: boolean;
	// 仅在本轮绑定内存中引用最后一次已回填的完整正文。编辑后失效，不跨轮缓存。
	lastSaved?: string | null;
}
interface LocalTurn {
	binding?: Binding;
	eventId?: string;
	sending: boolean;
	grant?: Grant;
	finished?: boolean;
	write?: TurnWrite;
}
const execution = z.object({
	output: z.string(),
	is_error: z.boolean(),
});

export interface LocalToolsState extends z.infer<typeof catalog> {
	connected: boolean;
	enabled: boolean;
	/** 远端已有待处理的固定入口调用，但当前页面尚无本机授权。 */
	awaitingConnection: boolean;
	/** 仅本页首轮的扩展清单可补连；直接调用和缺失原绑定的请求须停止后重发。只供展示。 */
	waitingReason?: "catalog" | "direct" | "unbound";
	ids: string[];
	/** 当前绑定的执行权限。turn 预授权只属于下一次发送，审批中的授权只属于已核实的原轮次。 */
	permission?: Permission;
	/** 兼容旧视图。实际执行还要核对授权、轮次和写入限制。 */
	automatic: boolean;
	busy: boolean;
	running?: string;
	/** 仅用于匹配本机正在执行的请求，拒绝回填不代表执行。 */
	executingRequestId?: string;
	pending?: LocalToolCall;
	error?: string;
	/** 显示层按稳定标识翻译，不能把连接异常原文或工具参数用作界面文案。 */
	errorCode?: keyof typeof localErrors;
}

type Client = Pick<KitClient, "supports" | "localTools" | "submitLocalToolOutput"> &
	Partial<Pick<KitClient, "listEvents">>;
type Host = { request(input: unknown): Promise<unknown> };

function empty(): LocalToolsState {
	return {
		connected: false,
		workspace: "",
		tools: [],
		diagnostics: [],
		enabled: false,
		awaitingConnection: false,
		ids: [],
		permission: "ask",
		automatic: false,
		busy: false,
	};
}

function key(c: Pick<LocalToolCall, "session_thread_id" | "request_event_id" | "call_id">) {
	return JSON.stringify([normalizeFunctionThread(c.session_thread_id), c.request_event_id, c.call_id]);
}

// 仅比较时归一主线程，传给宿主和 Provider 的调用仍带各自收到的原始身份。
function canonicalCall(call?: LocalToolCall) {
	return call && canonical({ ...call, session_thread_id: normalizeFunctionThread(call.session_thread_id) });
}
const localErrors = {
	failed: "本机操作失败，请检查连接与授权。",
	upgradeRequired: "本机工具未返回有效的授权标识，已断开连接。请升级并重启 CLI 或桌面端，再重新连接授权。",
	unsupported: "当前智能体没有本地工具入口。请使用由新版 Kit 新建并发布的智能体开启新会话。",
	remote: "无法确认远程会话的本地工具状态，请重新检查。",
	stale: "本次调用已失效，请重新核对。",
	targetChanged: "本机工作目录或授权已变化，旧请求已暂停。请核对上次结果，停止本轮后重新发起。",
	receipt: "回填状态待核对，请检查后重试。",
	execution: "执行结果未知，请检查本机结果，避免重复执行。",
};

class LocalToolError extends Error {
	constructor(readonly code: keyof typeof localErrors) {
		super(localErrors[code]);
	}
}

function failure(error: unknown) {
	const errorCode = error instanceof LocalToolError ? error.code : error instanceof KitError ? "remote" : "failed";
	return { errorCode, error: localErrors[errorCode] } as const;
}

const dispatch = z.strictObject({ name: z.string(), arguments: z.record(z.string(), z.unknown()) });
type Result = z.infer<typeof execution>;

function isEntry(call: LocalToolCall) {
	return call.name === "kit_local_catalog" || call.name === "kit_local_call" || isDirectLocalTool(call.name);
}

function waiting(reason?: LocalToolsState["waitingReason"]) {
	return { awaitingConnection: !!reason, waitingReason: reason };
}

function waitingAfterDisconnect(state: LocalToolsState) {
	return waiting(state.awaitingConnection || state.pending ? "unbound" : undefined);
}

// 只解释当前待办。启用时 bind 仍会重新核对远端轮次和调用，不能据此关联新授权。
function waitingForBinding(remote: LocalToolState, turn: LocalTurn | undefined, interrupted: ReadonlySet<string>) {
	const pending = remote.pending.filter((item) => isEntry(item) && !interrupted.has(item.request_event_id));
	if (!pending.length) return waiting();
	if (pending.some((item) => isDirectLocalTool(item.name))) return waiting("direct");
	if (!turn?.eventId || turn.eventId !== remote.turn_event_id || turn.binding) return waiting("unbound");
	return waiting(pending.every((item) => item.name === "kit_local_catalog") ? "catalog" : "unbound");
}
const writes = new Set(["kit_local_write", "kit_local_edit"]);

function turnWrite(input?: WriteTarget): TurnWrite | undefined {
	if (input === undefined) return;
	return { target: WriteTargetSchema.parse(input), blocked: false };
}

/** 自动判断只能收紧当前授权，不能在缺少写入工具时先发送、再用新的本机绑定认领。 */
function checkInferredBinding(current?: Binding, write?: TurnWrite) {
	if (write?.target.source !== "inferred") return;
	if (current && !current.inferredWriteProtection)
		throw new KitError("invalid_request", "请使用支持自动写入保护的新版 CLI 或桌面端重新连接");
	if (write.target.location === "local" && !current?.tools.some(({ name }) => writes.has(name)))
		throw new KitError("invalid_request", "请先连接本机工作区并启用文件写入工具");
}

/** 清单可能来自同一绑定的旧轮次。每次执行仍按当前轮的写入位置核对实际工具和路径。 */
function checkWrite(write: TurnWrite, call: LocalToolCall): Result | undefined {
	if (isLocalReadTool(call.name)) return;
	if (!writes.has(call.name))
		return { output: "本轮只允许使用本机文件工具。请停止，不要改用其他工具。", is_error: true };
	const proposal = matchFileWrite(write.target, "local", call);
	if (write.blocked || !proposal || (write.path !== undefined && proposal.path !== write.path)) {
		write.blocked = true;
		return { output: "本轮未授权写入此位置。请停止，不要改用其他工具、文件或云端。", is_error: true };
	}
	// 首次展示给用户的文件在本轮内固定。选过一次文件不等于授权后续的逐次写入。
	write.path = proposal.path;
	// 新 ID 只回报上次执行事实，不能断言文件仍未改变。绝不沿用旧批准或再次执行。
	if (typeof write.lastSaved === "string" && write.lastSaved === savedText(call)) {
		return { output: "前次已保存，本次重复请求未执行。请勿重试，如需确认当前内容请只读核对。", is_error: false };
	}
}

function needsApproval(current: Binding, call: LocalToolCall, automatic: boolean, write?: TurnWrite) {
	if (write && writes.has(call.name))
		return (
			write.lastSaved !== undefined ||
			!automatic ||
			write.target.source === "inferred" ||
			write.target.location !== "local" ||
			!write.target.path
		);
	return current.confirm.includes(call.name) && !automatic;
}

function savedText(call: LocalToolCall) {
	const { content } = call.arguments;
	return call.name === "kit_local_write" && Object.keys(call.arguments).length === 2 && typeof content === "string"
		? content
		: null;
}

function rememberWrite(write: TurnWrite | undefined, call: LocalToolCall, result: LocalToolOutput) {
	if (!write || !writes.has(call.name)) return;
	if (result.is_error) write.blocked = true;
	else write.lastSaved = savedText(call);
}

function resolveCall(call: LocalToolCall, current: Binding, write?: TurnWrite): LocalToolCall | Result {
	if (isDirectLocalTool(call.name)) {
		const selected = current.tools.filter((tool) => tool.name === call.name);
		if (selected.length !== 1 || canonical(selected[0]?.parameters) !== canonical(directParameters(call.name)))
			return { output: "当前会话未授权此本机工具或工具参数声明不匹配。", is_error: true };
		if (!directInputMatches(call.name, call.arguments))
			return { output: "请按独立本机工具的参数结构直接提供参数。", is_error: true };
		return call;
	}
	if (call.name === "kit_local_catalog") {
		const tools = write ? [] : current.tools.filter((tool) => isLocalExtension(tool.name));
		const output = JSON.stringify({ tools });
		return output.length <= 131072
			? { output, is_error: false }
			: { output: "本机工具清单过大，请减少选择项。", is_error: true };
	}
	const args = dispatch.safeParse(call.arguments);
	if (call.name !== "kit_local_call" || !args.success)
		return { output: "请按本机清单提供工具名和参数对象。", is_error: true };
	if (!isLocalExtension(args.data.name))
		return { output: "请直接调用对应的独立本机工具，不能通过清单转发。", is_error: true };
	if (!current.tools.some((tool) => tool.name === args.data.name))
		return { output: "当前会话未授权该本机工具。", is_error: true };
	return { ...call, ...args.data };
}

function withIdentity(call: LocalToolCall, value: Result) {
	const { call_id, request_event_id, session_thread_id } = call;
	const { output, is_error } = value;
	return {
		call_id,
		request_event_id,
		session_thread_id,
		output,
		is_error,
	};
}

/** 当前打开的会话独占本机连接。历史和 SSE 只触发核验，真正可执行的调用必须来自服务端待办。 */
export function createLocalToolsController(client: Client, host: Host) {
	const store = createObservable(empty());
	const state = store.getSnapshot;
	let grant: Grant | undefined;
	const set = (change: Partial<LocalToolsState>) => {
		if (change.errorCode || change.enabled === false) grant = undefined;
		store.set({ ...state(), ...change, permission: grant?.mode ?? "ask", automatic: !!grant });
	};
	let sessionId: string | undefined;
	let generation = new AbortController();
	let hostOpen = false;
	let active: Binding | undefined;
	let turn: LocalTurn | undefined;
	let guardedBinding = false;
	// 仅记录当前绑定实际提交过的清单。具体调用还需服务端从历史确认清单先于该请求生效。
	const catalogs = new Set<string>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let reading = false;
	let stopped = false;
	let waitingForAction = false;
	let waitingChecks = 0;
	let approvalEpoch = 0;
	let runningCall: LocalToolCall | undefined;
	let retryResult: SavedResult | undefined;
	let snapshotFailures = 0;
	const handled = new Set<string>();
	let interruptedRequests = new Set<string>();

	// 授权只存在页面内存里。每次选择都创建新对象，避免把后来的授权追溯到已经发出的请求。
	function setPermission(mode: Permission): boolean {
		if (mode !== "ask") {
			const s = state();
			if (mode !== "turn" && mode !== "session") return false;
			if (
				!s.connected ||
				!s.enabled ||
				s.busy ||
				s.pending ||
				s.running ||
				s.awaitingConnection ||
				s.error ||
				turn?.sending
			)
				return false;
		}
		approvalEpoch++;
		grant = mode === "ask" ? undefined : { mode, used: false };
		set({});
		return true;
	}

	function resetPermission() {
		if (grant) setPermission("ask");
	}

	// requires_action 暂时恢复 running 不代表回合结束。仅由宿主在真正的终态调用。
	function finishTurn() {
		if (!turn || turn.finished) return;
		turn.finished = true;
		approvalEpoch++;
		if (grant?.mode === "turn" && grant === turn.grant) resetPermission();
		if (state().pending) set({ pending: undefined });
	}

	function invalidate() {
		generation.abort();
		generation = new AbortController();
		clearTimeout(timer);
		reading = false;
		snapshotFailures = 0;
		waitingChecks = 0;
	}
	function revoke() {
		active = undefined;
		guardedBinding = false;
		catalogs.clear();
		retryResult = undefined;
		turn = undefined;
	}
	function disconnect() {
		invalidate();
		grant = undefined;
		stopped = false;
		if (hostOpen) void host.request({ op: "disconnect" }).catch(() => {});
		hostOpen = false;
		revoke();
		handled.clear();
		interruptedRequests.clear();
		runningCall = undefined;
		store.set({ ...empty(), ...waitingAfterDisconnect(state()) });
	}
	function select(id?: string) {
		if (sessionId === id) return;
		disconnect();
		waitingForAction = false;
		sessionId = id;
		set(waiting());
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
				// 旧宿主可能已在本机建立授权，不能继续持有或重试没有标识的绑定。
				if (error instanceof LocalToolError && error.code === "upgradeRequired") disconnect();
				else revoke();
				set({
					...failure(error),
					enabled: false,
					...waitingAfterDisconnect(state()),
				});
			}
			throw error;
		} finally {
			if (!signal.aborted) set({ busy: false });
		}
	}
	async function connect() {
		await configure(async (signal) => {
			hostOpen = true;
			if (active) revoke();
			set({ enabled: false, connected: false, ids: [] });
			const list = catalog.parse(await host.request({ op: "list" }));
			signal.throwIfAborted();
			set({ ...list, connected: true });
		});
		// 选择目录或重连会取消旧查询。即使之前的补查已结束，也要重新核验当前轮。
		if (waitingForAction) refresh(true);
	}

	async function bind(id: string, ids: string[], signal: AbortSignal) {
		// 同一页面首次等待连接的轮次可由用户主动接入。已绑定过的轮次不能被新授权认领。
		const first = !active && turn?.eventId && state().awaitingConnection ? turn : undefined;
		revoke();
		const current = await client.localTools(id, signal);
		signal.throwIfAborted();
		if (current.turn_unconfirmed) throw new LocalToolError("targetChanged");
		if (current.mode !== "preset") throw new LocalToolError("unsupported");
		// 宿主绑定永远保持逐次确认。SDK 每次核实原轮和当前授权后，只批准这一笔实际请求。
		const result = await host.request({ op: "bind", sessionId: id, ids, automatic: false });
		signal.throwIfAborted();
		const parsed = binding.safeParse(result);
		if (!parsed.success) {
			if (parsed.error.issues.some((issue) => issue.path[0] === "bindingId"))
				throw new LocalToolError("upgradeRequired");
			throw new LocalToolError("failed");
		}
		const next = parsed.data;
		active = next;
		if (
			first &&
			first.eventId === current.turn_event_id &&
			current.pending.some((c) => c.name === "kit_local_catalog") &&
			!current.pending.some((c) => isDirectLocalTool(c.name))
		) {
			checkInferredBinding(next, first.write);
			first.binding = next;
			turn = first;
		}
	}
	async function enable(ids: string[], automatic: boolean) {
		if (!state().connected || !ids.length) throw new Error("请连接本机并选择工具");
		const selected = [...new Set(ids)];
		await configure(async (signal) => {
			resetPermission();
			const epoch = approvalEpoch;
			if (sessionId) await bind(sessionId, selected, signal);
			signal.throwIfAborted();
			stopped = false;
			if (automatic === true && epoch === approvalEpoch) grant = { mode: "session", used: false };
			set({ enabled: true, ids: selected, ...waiting() });
		});
		refresh();
	}
	async function beforeSend(id: string, writeTarget?: WriteTarget) {
		// 不依赖 UI 一定能观察到终态。断流、发送失败或再次发题均不得沿用旧轮授权。
		if ((grant?.mode === "turn" && grant.used) || turn?.sending) resetPermission();
		const selected = grant;
		try {
			return await prepareSend(id, writeTarget);
		} catch (error) {
			if (selected === grant) resetPermission();
			throw error;
		}
	}
	async function prepareSend(id: string, writeTarget?: WriteTarget) {
		if (state().busy) throw new Error("请等待本地工具就绪");
		const write = turnWrite(writeTarget);
		if (!sessionId) {
			sessionId = id;
			if (state().enabled) await configure((signal) => bind(id, state().ids, signal));
		} else if (sessionId && id !== sessionId) {
			throw new Error("会话已切换");
		}
		if (state().awaitingConnection) throw new Error("请连接本机或停止本轮");
		checkInferredBinding(active, write);
		stopped = false;
		waitingForAction = false;
		waitingChecks = 0;
		const sending: LocalTurn = { binding: active, sending: true, write, grant };
		if (grant) grant.used = true;
		turn = sending;
		return (eventIds: readonly string[]) => {
			if (turn !== sending || !sending.sending || id !== sessionId) return;
			sending.sending = false;
			// 只认本次发送返回的唯一 ID，不能把下一条看到的用户事件当作自己的消息。
			if (eventIds.length === 1 && eventIds[0]) sending.eventId = eventIds[0];
			else resetPermission();
			// 同轮其他 Function 也会触发 running。只有新轮受理后才放下旧回执，
			// 并隔离仍在途的旧清单回填或手动核对。
			if (!stopped && sending.eventId && retryResult && sending.eventId !== retryResult.turnEventId) {
				invalidate();
				handled.add(key(retryResult.call));
				retryResult = undefined;
				set({ busy: false, error: undefined, errorCode: undefined });
			}
			refresh();
		};
	}

	async function submit(id: string, call: LocalToolCall, result: LocalToolOutput, signal: AbortSignal) {
		if (result.is_error) resetPermission();
		const write = turn?.write;
		const saved: SavedResult = { turnEventId: turn?.eventId, call, result };
		retryResult = saved;
		const accepted = await client.submitLocalToolOutput(id, result, signal);
		signal.throwIfAborted();
		const ids = accepted?.event_ids;
		if (saved !== retryResult) return;
		if (!Array.isArray(ids) || ids.length !== 1 || !validOutputId(ids[0], saved)) {
			// 已收到受理响应但无法确定输出事件。即使旧待办仍可见，也只能按原回执查历史。
			retryResult.historyOnly = true;
			throw new LocalToolError("receipt");
		}
		acceptResult(call, result, write);
	}

	function acceptResult(call: LocalToolCall, result: LocalToolOutput, write?: TurnWrite) {
		rememberWrite(write, call, result);
		if (call.name === "kit_local_catalog" && !result.is_error) catalogs.add(key(call));
		handled.add(key(call));
		retryResult = undefined;
	}
	function beginCall(call: LocalToolCall, decision?: Decision) {
		runningCall = call;
		set({
			busy: true,
			running: call.name,
			executingRequestId: decision === false ? undefined : call.request_event_id,
			pending: undefined,
		});
	}
	async function execute(id: string, current: Binding, call: LocalToolCall, signal: AbortSignal, decision?: Decision) {
		const write = turn?.write;
		if (write) guardedBinding = true;
		const scope =
			guardedBinding || current.scopedCancellation ? { turnEventId: turn?.eventId, writeTarget: write?.target } : {};
		beginCall(call, decision);
		try {
			signal.throwIfAborted();
			const approved = !!decision || (authorized() && current.confirm.includes(call.name));
			const value =
				decision === false
					? { output: "用户拒绝了本机工具调用", is_error: true }
					: execution.parse(
							await host.request({
								op: "execute",
								bindingId: current.bindingId,
								sessionId: id,
								...scope,
								call,
								approved,
							}),
						);
			signal.throwIfAborted();
			if (write && writes.has(call.name) && value.is_error) write.blocked = true;
			// 等待回填时不再显示正在操作文件。保留 running 供原有取消与对账逻辑使用。
			set({ executingRequestId: undefined });
			signal.throwIfAborted();
			await submit(id, call, withIdentity(call, value), signal);
		} finally {
			if (runningCall === call) runningCall = undefined;
		}
	}

	function verifyBinding(remote: LocalToolState) {
		if (remote.turn_unconfirmed) {
			set({ ...waiting(), pending: undefined, ...failure(new LocalToolError("targetChanged")) });
			return;
		}
		if (remote.mode !== "preset") {
			waitingForAction = false;
			waitingChecks = 0;
			if (active) {
				disconnect();
				set(failure(new LocalToolError("unsupported")));
			}
			set(waiting());
			return;
		}
		if (!active) {
			set(waitingForBinding(remote, turn, interruptedRequests));
			return;
		}

		return active;
	}

	function fromCurrentCatalog(remote: LocalToolState, call: LocalToolCall) {
		const matches = remote.catalogs?.filter((c) => c.request_event_id === call.request_event_id);
		const source = matches?.length === 1 ? matches[0] : undefined;
		if (
			!source ||
			normalizeFunctionThread(call.session_thread_id) !== normalizeFunctionThread(source.session_thread_id)
		)
			return false;
		return catalogs.has(
			key({
				session_thread_id: source.session_thread_id,
				request_event_id: source.catalog_request_event_id,
				call_id: source.catalog_call_id,
			}),
		);
	}

	function verifyTurn(remote: LocalToolState, current: Binding) {
		if (!turn?.eventId || turn.binding !== current || turn.eventId !== remote.turn_event_id)
			throw new LocalToolError("targetChanged");
		if (canonical(turn.write?.target) !== canonical(remote.write_target)) {
			if (turn.write) turn.write.blocked = true;
			throw new LocalToolError("targetChanged");
		}
		if (turn.write && remote.write_blocked) turn.write.blocked = true;
		return turn.write;
	}

	function nextCall(remote: LocalToolState, current: Binding) {
		if (turn?.finished && !retryResult) return;
		const raw = remote.pending.find(
			(item) => isEntry(item) && !interruptedRequests.has(item.request_event_id) && !handled.has(key(item)),
		);
		if (!raw || turn?.sending) return;
		const write = verifyTurn(remote, current);
		if (raw.name === "kit_local_call" && !fromCurrentCatalog(remote, raw)) {
			// 新一轮可能沿用旧目录清单。只允许先重新查清单，不能用新清单追认这个请求。
			return {
				call: raw,
				value: {
					output: "本次授权的清单尚未核实。请先调用 kit_local_catalog 获取当前清单，再发起新请求。",
					is_error: true,
				},
			};
		}
		const target = resolveCall(raw, current, write);
		if ("output" in target) return { call: raw, value: target };
		return { call: target };
	}

	async function reconcileResult(
		id: string,
		current: Binding,
		saved: SavedResult,
		remote: LocalToolState,
		signal: AbortSignal,
	) {
		const owner = turn;
		if (!owner?.eventId || owner.eventId !== saved.turnEventId || owner.binding !== current)
			throw new LocalToolError("receipt");
		if (remote.pending.length) verifyTurn(remote, current);
		const receipt = await confirmedLocalReceipt(client, id, saved, signal);
		signal.throwIfAborted();
		if (!receipt || owner !== turn || active !== current || saved !== retryResult) throw new LocalToolError("receipt");
		acceptResult(saved.call, saved.result, owner.write);
		// 后续调用由下一次刷新重新取待办，不消费对账前的快照。
	}
	async function processNext(
		id: string,
		remote: LocalToolState,
		signal: AbortSignal,
		approval?: Approval,
		retry?: boolean,
	) {
		const current = verifyBinding(remote);
		if (!current) return;
		if (!retryResult) return routeCall(id, current, nextCall(remote, current), signal, approval);
		if (!retry) throw new LocalToolError("receipt");
		const saved = retryResult;
		// 原调用已不在待办时先核对历史，不能据此重跑或假定成功。
		const pending = remote.pending.find((item) => key(item) === key(saved.call));
		if (!pending || saved.historyOnly) return reconcileResult(id, current, saved, remote, signal);
		const next = nextCall({ ...remote, pending: [pending] }, current);
		if (canonicalCall(next?.call) !== canonicalCall(saved.call)) throw new LocalToolError("stale");
		await submit(id, saved.call, saved.result, signal);
	}

	function verifyDecision(approval: Approval, call?: LocalToolCall) {
		if (call && canonicalCall(state().pending) === approval.original && canonicalCall(call) === approval.original)
			return;
		if (turn?.write) turn.write.blocked = true;
		throw new LocalToolError("stale");
	}

	function authorized() {
		return !!grant && turn?.grant === grant && !turn.finished;
	}

	function authorizeDecision(current: Binding, decision?: Decision) {
		if (active !== current || turn?.binding !== current || turn.finished) throw new LocalToolError("targetChanged");
		if (decision === "turn" || decision === "session") {
			// 只在远端仍是原审批卡、原绑定与原目标且写入校验通过后升级，后续写入仍需逐笔通过保护。
			grant = { mode: decision, used: true };
			turn.grant = grant;
		}
	}

	async function routeCall(
		id: string,
		current: Binding,
		next: ReturnType<typeof nextCall>,
		signal: AbortSignal,
		approval?: Approval,
	) {
		const call = next?.call;
		const write = turn?.write;
		if (approval) verifyDecision(approval, call);
		if (!call) return set({ pending: undefined });
		if (next.value) return submit(id, call, withIdentity(call, next.value), signal);
		const skipped = write && checkWrite(write, call);
		if (skipped) {
			set({ pending: undefined });
			return submit(id, call, withIdentity(call, skipped), signal);
		}
		if (!approval && needsApproval(current, call, authorized(), write)) {
			set({ pending: call });
			return;
		}
		authorizeDecision(current, approval?.decision);
		await execute(id, current, call, signal, approval?.decision);
	}

	function afterCheck(signal: AbortSignal, submitted: boolean) {
		if (signal.aborted) return;
		reading = false;
		// 手动核对也可能被阶段变化打断。只要原结果还在，就保持暂停。
		set({
			busy: false,
			running: undefined,
			executingRequestId: undefined,
			...(retryResult && state().errorCode !== "targetChanged" ? failure(new LocalToolError("receipt")) : {}),
		});
		if (state().pending || state().error) return;
		scheduleCheck(submitted);
	}
	function scheduleCheck(submitted: boolean) {
		// 清单回填也会立即触发下一次 Function 调用，SSE 可能早于回填响应到达。
		if (active) {
			timer = setTimeout(refresh, submitted ? 500 : 5000);
			return;
		}
		// SSE 可能先于分页历史。未连接时只短暂补查，用户已连接时继续低频等待。
		if (!waitingForAction || state().awaitingConnection) return;
		if (waitingChecks > 0) {
			timer = setTimeout(refresh, 500 * 2 ** (3 - waitingChecks));
			waitingChecks--;
		} else if (state().connected) timer = setTimeout(refresh, 10000);
	}
	function failedCheck(error: unknown) {
		const reason = retryResult
			? new LocalToolError("receipt")
			: state().running
				? new LocalToolError("execution")
				: error;
		if (state().running && !retryResult) disconnect();
		set({ ...failure(reason), pending: undefined });
	}
	function checkSession(retry: boolean) {
		if (state().errorCode === "targetChanged" || state().errorCode === "upgradeRequired") return;
		if (stopped || reading || state().busy || (state().error && !retry)) return;
		return sessionId;
	}
	function handleFailure(error: unknown) {
		const transient =
			active &&
			!retryResult &&
			!state().running &&
			error instanceof KitError &&
			error.retryable &&
			["provider_error", "rate_limited"].includes(error.code);
		failedCheck(error);
		// 只补查只读快照，不重放批准或提交。故障后已降回每次确认。
		if (!transient) return;
		const delay = [1000, 3000, 8000][snapshotFailures++];
		if (delay) timer = setTimeout(() => void check(undefined, "snapshot"), delay);
	}
	async function check(approval?: Approval, retry: boolean | "snapshot" = false) {
		const id = checkSession(!!retry);
		if (!id) return;
		const { signal } = generation;
		const epoch = approvalEpoch;
		const owner = turn;
		const current = () => epoch === approvalEpoch && turn === owner;
		let processing = false;
		reading = true;
		const handledBefore = handled.size;
		clearTimeout(timer);
		if (approval || retry) set({ busy: true, error: undefined, errorCode: undefined });
		try {
			const remote = await client.localTools(id, signal);
			signal.throwIfAborted();
			if (!current()) return;
			processing = true;
			snapshotFailures = 0;
			await processNext(id, remote, signal, approval, retry === true);
		} catch (error) {
			// 旧轮的只读查询不能撤销后续授权。已进入执行或提交阶段的错误必须保留。
			if (!signal.aborted && (processing || current())) handleFailure(error);
		} finally {
			afterCheck(signal, handled.size > handledBefore);
		}
	}
	function finishWaiting() {
		if (!waitingForAction) return;
		waitingForAction = false;
		// 其他页面结束了本轮。只取消待办查询，不能中断用户正在进行的本机配置。
		if (!active && !state().busy) invalidate();
		if (state().awaitingConnection) set(waiting());
	}
	function finishRemoteTurn(interrupted: boolean) {
		approvalEpoch++;
		finishWaiting();
		if (state().errorCode === "targetChanged") set({ error: undefined, errorCode: undefined });
		const pending = state().pending;
		if (interrupted && !stopped) {
			const call = runningCall ?? retryResult?.call;
			if (call) {
				void cancelRemotelyInterruptedCall(call);
				return true;
			}
			if (pending) handled.add(key(pending));
		}
		if (pending) {
			set({ pending: undefined });
			return true;
		}
		return !active;
	}
	function applyInterruptedRequests(ids: readonly string[]) {
		if (turn?.eventId && !turn.finished && ids.some((id) => !interruptedRequests.has(id))) resetPermission();
		interruptedRequests = new Set(ids);
		const call = runningCall ?? retryResult?.call;
		if (!stopped && call && interruptedRequests.has(call.request_event_id)) {
			void cancelRemotelyInterruptedCall(call);
			return true;
		}
		const pending = state().pending;
		if (pending && interruptedRequests.has(pending.request_event_id)) {
			approvalEpoch++;
			set({ pending: undefined });
		}
		return false;
	}
	function refresh(requiresAction?: boolean, interrupted: boolean | readonly string[] = false) {
		if (interrupted === true) resetPermission();
		if (typeof interrupted !== "boolean" && applyInterruptedRequests(interrupted)) return;
		if (requiresAction === false && finishRemoteTurn(interrupted === true)) return;
		if (requiresAction && !stopped) {
			waitingForAction = true;
			waitingChecks = 3;
		}
		if (!state().pending) void check();
	}
	function reconcileStop(remote: LocalToolState) {
		const current = verifyBinding(remote);
		if (!current) return;
		// 中断响应丢失时，空待办也不能证明回填已送达或调用已关闭。
		if (retryResult) {
			set(failure(new LocalToolError("receipt")));
			return;
		}
		const next = nextCall(remote, current);
		if (!next) set({ pending: undefined });
		else if (canonicalCall(next.call) !== canonicalCall(state().pending)) {
			set({ pending: undefined, ...failure(new LocalToolError("stale")) });
		}
	}
	async function recoverStop(signal: AbortSignal) {
		// 远端可能已收到中断但丢失响应。只查状态，不派发、不重交结果。
		set({ running: undefined });
		if (!sessionId || (!active && !state().awaitingConnection)) return;
		try {
			const remote = await client.localTools(sessionId, signal);
			if (!signal.aborted) reconcileStop(remote);
		} catch {
			if (!signal.aborted) set({ ...failure(new LocalToolError("remote")), pending: undefined });
		}
	}
	function completeStop() {
		runningCall = undefined;
		retryResult = undefined;
		waitingForAction = false;
		set({
			busy: false,
			running: undefined,
			pending: undefined,
			...waiting(),
			...(["receipt", "targetChanged"].includes(state().errorCode ?? "")
				? { error: undefined, errorCode: undefined }
				: {}),
		});
	}
	function executionUnknown(interrupted: boolean) {
		disconnect();
		set({
			...failure(new LocalToolError("execution")),
			...waiting(interrupted ? undefined : "unbound"),
		});
	}
	function cancellationTurn(owner: LocalTurn, call?: LocalToolCall) {
		// 下一轮可能正在等受理回执，旧结果的定向中断仍按原轮核对。
		if (!call && owner.finished) return;
		return call && retryResult?.call === call ? retryResult.turnEventId : owner.eventId;
	}
	function hostCancellation(call?: LocalToolCall) {
		if (!hostOpen || !active || !sessionId || turn?.binding !== active) return;
		// 旧宿主只有无目标取消。清单回填和普通对话均没有交给宿主执行，不能误停先前的任务。
		if (!active.scopedCancellation) return state().executingRequestId ? { op: "cancel" } : undefined;
		const turnEventId = cancellationTurn(turn, call);
		if (!turnEventId) return;
		const target = { bindingId: active.bindingId, sessionId, turnEventId };
		if (!call) return { op: "cancel", target };
		const { request_event_id, call_id, session_thread_id } = call;
		return { op: "cancel", target: { ...target, call: { request_event_id, call_id, session_thread_id } } };
	}
	async function interruptBoth(cancellation: ReturnType<typeof hostCancellation>, interrupt?: () => Promise<void>) {
		const [remote, local] = await Promise.allSettled([
			Promise.resolve().then(interrupt),
			cancellation ? host.request(cancellation) : undefined,
		]);
		return { interrupted: remote.status === "fulfilled", canceled: local.status === "fulfilled" };
	}
	async function stop(interrupt?: () => Promise<void>, call?: LocalToolCall) {
		if (stopped) return;
		stopped = true;
		const cancellation = hostCancellation(call);
		invalidate();
		resetPermission();
		const { signal } = generation;
		const running = state().running;
		set({ busy: true, executingRequestId: undefined });
		// 先封住旧一轮的执行和回填。中断未确认前保留审批卡，禁止再次决策。
		const { interrupted, canceled } = await interruptBoth(cancellation, interrupt);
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
	async function cancelRemotelyInterruptedCall(call: LocalToolCall) {
		// 远端已中断，只取消本机操作，并忽略分页历史可能短暂返还的旧调用。
		handled.add(key(call));
		// 定向中断可能放下尚未收到确认的回执。即使本轮其他线程仍在运行，也不能换 ID 再写。
		if (turn?.write && writes.has(call.name)) turn.write.blocked = true;
		const stopping = stop(undefined, call);
		const { signal } = generation;
		try {
			await stopping;
		} catch {
			return;
		}
		if (signal.aborted) return;
		stopped = false;
		refresh();
	}

	return {
		getSnapshot: store.getSnapshot,
		subscribe: store.subscribe,
		connect,
		enable,
		setPermission,
		beforeSend,
		finishTurn,
		select,
		refresh,
		decide: async (allow: Decision, expectedCall?: LocalToolCall) => {
			if (typeof allow !== "boolean" && allow !== "turn" && allow !== "session") return;
			const pending = state().pending;
			if (!pending) return;
			const original = canonicalCall(pending);
			if (!original || (expectedCall !== undefined && canonicalCall(expectedCall) !== original)) return;
			await check({ decision: allow, original });
		},
		retry: () => check(undefined, true),
		cancel: (interrupt?: () => Promise<void>) => stop(interrupt),
		disconnect,
		dispose: disconnect,
	};
}
