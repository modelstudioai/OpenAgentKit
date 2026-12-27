import { type ChatSnapshot, type ChatToolApproval, sleep } from "@openagentkit/sdk/chat";
import {
	eventDataOf,
	inferWriteTarget,
	KitError,
	parseToolArguments,
	type SessionEvent,
	sessionStatusOf,
	stopReasonOf,
	type ToolApprovalDecision,
	threadIdOf,
	type WriteTarget,
	WriteTargetSchema,
} from "@openagentkit/sdk/protocol";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { createLocalToolsController, type LocalToolsState } from "@openagentkit/sdk/sessions";
import i18n from "i18next";
import { desktopLocalTools } from "./host.ts";

export const DEFAULT_TOOLS_PORT = "47329";
export type DesktopPicker = "configure" | "mcpConfig" | "skillsDir";

function validPort(port: string) {
	return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535;
}

export function connectionValid(port: string, code: string) {
	return validPort(port) && /^\d{8}$/.test(code);
}

export function localCommand(server: string, port: string) {
	const override = port !== DEFAULT_TOOLS_PORT && validPort(port) ? ` --port ${Number(port)}` : "";
	const origin = window.location.origin;
	const api = new URL(server, origin).origin;
	// 示例可直接复制到终端，不能把 ?api= 中的 shell 元字符拼入命令。
	if (![origin, api].every((value) => /^https?:\/\/[a-z0-9._:[\]-]+$/i.test(value))) return "";
	return [
		"pnpm install --frozen-lockfile",
		"pnpm --filter @openagentkit/local-tools build",
		`node packages/local-tools/dist/bin.js start --origin "${origin}" --server-origin "${api}" --workspace .${override}`,
	].join("\n");
}

interface Connection {
	url: string;
	token: string;
}

// 限制在本机 IPv4 回环地址。独立于 Kit 身份，连接码只发一次，令牌仅存在当前连接的闭包内。
async function post(url: string, input: unknown, token?: string, closing = false) {
	const response = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify(input),
		credentials: "omit",
		redirect: "error",
		referrerPolicy: "no-referrer",
		cache: "no-store",
		keepalive: closing,
		signal: AbortSignal.timeout(token && !closing ? 180_000 : 15_000),
	});
	if (!response.ok) throw new Error(`Local tools HTTP ${response.status}`);
	const parsed: unknown = await response.json();
	if (!parsed || typeof parsed !== "object" || "error" in parsed) throw new Error("Local tools connection failed");
	return parsed;
}

async function connectCli(port: string, code: string): Promise<Connection> {
	if (!connectionValid(port, code)) throw new Error("Invalid CLI connection");
	const url = `http://127.0.0.1:${Number(port)}`;
	const result = await post(`${url}/connect`, { code });
	if (!("token" in result) || typeof result.token !== "string" || !result.token) throw new Error("Invalid CLI token");
	return { url, token: result.token };
}

function closeCli(connection: Connection) {
	return post(`${connection.url}/rpc`, { op: "disconnect" }, connection.token, true).catch(() => undefined);
}

export function createLocalToolsHost() {
	const desktop = desktopLocalTools();
	let connection: Connection | undefined;
	let generation = 0;
	let configured: number | undefined;
	let choosing = false;

	async function prepare(port: string, code: string, picker: DesktopPicker | "skydive" = "configure") {
		const turn = ++generation;
		if (desktop) {
			choosing = true;
			try {
				if (!(await desktop({ op: picker })) || turn !== generation) return false;
				configured = turn;
				return true;
			} finally {
				if (turn === generation) choosing = false;
			}
		}
		const next = await connectCli(port, code);
		if (turn !== generation) {
			void closeCli(next);
			return false;
		}
		connection = next;
		return true;
	}

	function disconnect() {
		generation++;
		const previous = connection;
		connection = undefined;
		if (previous) void closeCli(previous);
		if (desktop && (choosing || configured !== undefined)) void desktop({ op: "disconnect" }).catch(() => undefined);
		configured = undefined;
		choosing = false;
	}

	async function request(input: unknown): Promise<unknown> {
		if (input && typeof input === "object" && "op" in input && input.op === "disconnect") {
			disconnect();
			return null;
		}
		const before = configured;
		const current = connection;
		if (desktop && before !== undefined) {
			const result = await desktop(input);
			// 用户取消扩展选择时保留已有授权和在途请求。
			if (before !== configured) throw new Error("Local tools disconnected");
			return result;
		}
		if (!current) throw new Error("Local tools disconnected");
		const result = await post(`${current.url}/rpc`, input, current.token);
		if (current !== connection || !("data" in result)) throw new Error("Invalid CLI response");
		return result.data;
	}
	async function ping() {
		const current = connection;
		if (!current) return true;
		try {
			await post(`${current.url}/rpc`, { op: "ping" }, current.token, true);
			return true;
		} catch {
			// 旧连接的超时不能断开用户刚刚建立的新连接。
			return current !== connection;
		}
	}
	return { desktop: !!desktop, prepare, disconnect, request, ping };
}

/** 首发前才可确认 Agent 版本是否提供本机工具。保留原草稿，交由用户决定是否普通重发。 */
export class LocalToolsSendError extends Error {}

function sameWriteTarget(a?: WriteTarget, b?: WriteTarget) {
	return a?.location === b?.location && a?.path === b?.path && a?.source === b?.source;
}

function connectionError(error: unknown, state: LocalToolsState, target?: WriteTarget) {
	if (state.errorCode === "upgradeRequired") return new LocalToolsSendError(localToolError(state));
	if (state.errorCode === "unsupported")
		return new LocalToolsSendError(target ? t("writeTarget.unsupported") : t("localTools.unsupportedSend"));
	if (target?.source === "inferred" && error instanceof KitError && error.code === "invalid_request")
		return new LocalToolsSendError(t("writeTarget.checkHost"));
	return error;
}

/** 聊天、首发页共享同一个连接，切换用户后销毁。不会把工作区或全自动授权写入浏览器存储。 */
export function createLocalWorkspace(client: KitClient) {
	const host = createLocalToolsHost();
	const sdk = createLocalToolsController(client, host);
	let connecting: symbol | undefined;
	let selected: string | undefined;
	const controller = {
		...sdk,
		select(id?: string) {
			// /connect 或原生选择器尚未返回时，SDK 还未接管宿主。
			if (connecting && selected !== id) disconnect();
			selected = id;
			sdk.select(id);
		},
	};
	const command = (port: string) => localCommand(client.transport.url("/"), port);
	let first: { id: string; writeTarget?: WriteTarget; ready: ReturnType<typeof controller.beforeSend> } | undefined;
	function prepareFirstSend(id: string, writeTarget?: WriteTarget) {
		// 导航会立即触发 select(id)。让 SDK 在同一调用栈认领刚创建的会话，避免草稿授权被丢弃或误传给旧会话。
		first = { id, writeTarget, ready: controller.beforeSend(id, writeTarget) };
		void first.ready.catch(() => undefined);
	}
	async function beforeSend(id: string, writeTarget?: WriteTarget) {
		const pending = first;
		first = undefined;
		try {
			if (pending?.id !== id) return await controller.beforeSend(id, writeTarget);
			const acknowledge = await pending.ready;
			if (!sameWriteTarget(pending.writeTarget, writeTarget)) {
				acknowledge([]);
				throw new LocalToolsSendError(t("writeTarget.changed"));
			}
			return acknowledge;
		} catch (error) {
			throw connectionError(error, controller.getSnapshot(), writeTarget);
		}
	}
	async function send(
		id: string,
		dispatch: (onAcknowledged: (eventIds: readonly string[]) => void) => Promise<void>,
		writeTarget?: WriteTarget,
	) {
		const acknowledge = await beforeSend(id, writeTarget);
		// 路由切换、发送失败或缺少回执时也要结束等待，不能把旧待办认作本次发送。
		let received = false;
		try {
			// 建会话和绑定期间可能断开连接。保持原限制，不把本机写入降级为普通消息。
			checkWriteTarget(writeTarget, controller.getSnapshot());
			await dispatch((ids) => {
				received = true;
				acknowledge(ids);
			});
		} finally {
			if (!received) acknowledge([]);
		}
	}
	async function connect(port: string, code: string, picker?: DesktopPicker | "skydive") {
		const attempt = Symbol();
		connecting = attempt;
		try {
			if (!(await host.prepare(port, code, picker)) || attempt !== connecting) return false;
			await controller.connect();
			return attempt === connecting;
		} catch (error) {
			if (attempt !== connecting) return false;
			if (!controller.getSnapshot().connected && !controller.getSnapshot().busy) host.disconnect();
			throw error;
		} finally {
			if (attempt === connecting) connecting = undefined;
		}
	}
	function disconnect() {
		first = undefined;
		connecting = undefined;
		controller.disconnect();
		host.disconnect();
	}
	function listen() {
		const timer = host.desktop
			? undefined
			: setInterval(async () => {
					if (!controller.getSnapshot().connected || (await host.ping())) return;
					disconnect();
					controller.refresh();
				}, 60_000);
		window.addEventListener("pagehide", disconnect);
		window.addEventListener("offline", disconnect);
		return () => {
			clearInterval(timer);
			window.removeEventListener("pagehide", disconnect);
			window.removeEventListener("offline", disconnect);
			disconnect();
		};
	}
	return { desktop: host.desktop, controller, command, connect, disconnect, listen, prepareFirstSend, send };
}

export type LocalWorkspace = ReturnType<typeof createLocalWorkspace>;

type CatalogTool = LocalToolsState["tools"][number];
const t = i18n.getFixedT(null, "chat");

/** 预览和提交使用同一规则。自动结果不写回用户的手选值，提交时按实际消息重新计算。 */
export function draftWriteTarget(text: string, enabled: boolean, selected?: WriteTarget, retained = false) {
	// 断连或首次绑定失败后，仍按当前草稿核对所有限制，包括只读、仅云端和待澄清。
	return selected ?? (enabled || retained ? inferWriteTarget(text) : undefined);
}

export function checkWriteTarget(target: WriteTarget | undefined, state: LocalToolsState) {
	if (target?.source !== "inferred") return;
	if (target.location === "confirm") throw new LocalToolsSendError(t("writeTarget.choose"));
	if (target.location !== "local") return;
	if (state.errorCode === "upgradeRequired") throw new LocalToolsSendError(localToolError(state));
	if (state.errorCode === "unsupported") throw new LocalToolsSendError(t("writeTarget.unsupported"));
	const canWrite = state.tools.some(
		(tool) => tool.kind === "file" && (tool.id === "write" || tool.id === "edit") && state.ids.includes(tool.id),
	);
	if (!state.enabled || !state.connected || !canWrite) throw new LocalToolsSendError(t("writeTarget.enableWrite"));
}

export const writeModes = ["normal", "local", "cloud", "none", "confirm"] as const;
export type WriteMode = (typeof writeModes)[number];

export function writeModeLabels(t: (key: `writeTarget.${WriteMode}${"" | "Hint"}`) => string) {
	return {
		normal: [t("writeTarget.normal"), t("writeTarget.normalHint")],
		local: [t("writeTarget.local"), t("writeTarget.localHint")],
		cloud: [t("writeTarget.cloud"), t("writeTarget.cloudHint")],
		none: [t("writeTarget.none"), t("writeTarget.noneHint")],
		confirm: [t("writeTarget.confirm"), t("writeTarget.confirmHint")],
	} as const;
}

export function parseWriteTarget(location: WriteMode, path: string) {
	if (location === "normal") return undefined;
	const parsed = WriteTargetSchema.safeParse({ location, ...(path ? { path } : {}) });
	return parsed.success ? parsed.data : null;
}

type ReviewState = Pick<ChatSnapshot, "sessionId" | "phase" | "providerTurn" | "canSend"> & { occupied: boolean };
type LocalDraftReview = {
	provider: Pick<ChatProvider, "listEvents">;
	current: () => ReviewState;
	submit: (decision: ToolApprovalDecision) => Promise<void>;
	notify: (text: string, variant: "success" | "error") => void;
	fill: (text: string, target: WriteTarget) => void;
};

function denialConfirmed(events: SessionEvent[], approval: ChatToolApproval) {
	const thread = approval.session_thread_id?.startsWith("sthr_") ? approval.session_thread_id : undefined;
	if (
		events.some(
			(event) =>
				!threadIdOf(event) && (event.type === "interrupt" || (event.type === "message" && event.role === "user")),
		)
	)
		return false;
	const replies = events.filter((event) => {
		if (event.type !== "tool_approval_response") return false;
		const data = eventDataOf(event);
		return data?.batch_id === approval.batch_id && data.call_id === approval.call_id;
	});
	const reply = replies[0];
	if (!reply || replies.length !== 1 || threadIdOf(reply) !== thread || eventDataOf(reply)?.result !== "deny")
		return false;
	const terminal = events.findLast((event) => event.type === "session_status" && !threadIdOf(event));
	return (
		!!terminal &&
		events.indexOf(terminal) > events.indexOf(reply) &&
		sessionStatusOf(terminal) === "idle" &&
		stopReasonOf(terminal)?.type === "end_turn"
	);
}

// 审批 POST 仅表示受理。按原请求向后读，不能把另一轮的拒绝、子线程结束或中断当作成功。
async function confirmedDenial(provider: LocalDraftReview["provider"], id: string, approval: ChatToolApproval) {
	if (!provider.listEvents || !approval.request_event_id) return false;
	let pageToken: string | undefined;
	const events: SessionEvent[] = [];
	const seen = new Set<string>();
	do {
		const page = await provider.listEvents(id, pageToken ? { pageToken } : { afterId: approval.request_event_id });
		events.push(...page.data);
		pageToken = page.next_page_token ?? undefined;
		if (pageToken && seen.has(pageToken)) return false;
		if (pageToken) seen.add(pageToken);
	} while (pageToken);
	return denialConfirmed(events, approval);
}

function localDraft(approval: ChatToolApproval) {
	const prior = approval.write_target;
	const target: WriteTarget = { location: "local" };
	let name: string | undefined;
	if (prior?.location === "local") {
		name = prior.path;
		if (prior.path && !prior.source) target.path = prior.path;
	} else {
		const file = parseToolArguments(approval.arguments)?.file_path;
		const last = typeof file === "string" ? file.split("/").at(-1) : undefined;
		if (last && /^[\p{L}\p{N}._-]+$/u.test(last) && parseWriteTarget("local", last)) name = last;
	}
	// 云端参数和旧轮推断仅作文字提示，不能当成用户手选的本机路径让首笔写入跳过确认。
	const text = name ? t("writeTarget.draftPath", { path: name }) : t("writeTarget.draft");
	return { text, target };
}

function completedTurn(state: ReviewState, start: string) {
	return (
		state.providerTurn?.startEventId === start &&
		state.providerTurn.status === "completed" &&
		state.phase === "idle" &&
		state.canSend
	);
}

async function waitForDenial(review: LocalDraftReview, sessionId: string, start: string, approval: ChatToolApproval) {
	const until = Date.now() + 30000;
	let checks = 0;
	while (Date.now() < until) {
		const state = review.current();
		if (state.sessionId !== sessionId || state.providerTurn?.startEventId !== start) return false;
		if (state.phase === "interrupted" || state.phase === "failed") return false;
		if (completedTurn(state, start)) {
			// 实时结束事件有时先于分页历史。最多补读两次，不重交拒绝。
			if (await confirmedDenial(review.provider, sessionId, approval)) return true;
			if (++checks === 3) return false;
		}
		await sleep(400);
	}
	return false;
}

/** 只提交一次拒绝。草稿必须由用户自行检查、编辑和发送。 */
export async function denyAndDraft(approval: ChatToolApproval, review: LocalDraftReview) {
	const { sessionId, providerTurn } = review.current();
	if (!sessionId) return;
	const current = () => review.current().sessionId === sessionId;
	try {
		await review.submit({
			batch_id: approval.batch_id,
			call_id: approval.call_id,
			...(approval.request_event_id ? { request_event_id: approval.request_event_id } : {}),
			result: "deny",
			deny_message: t("writeTarget.deny"),
		});
	} catch (error) {
		if (current()) review.notify(t("writeTarget.unknown"), "error");
		throw error;
	}
	if (!current()) return;
	const start = providerTurn?.status === "active" ? providerTurn.startEventId : undefined;
	const denied = start && (await waitForDenial(review, sessionId, start, approval).catch(() => false));
	const latest = review.current();
	if (latest.sessionId !== sessionId) return;
	if (!start || !denied || !completedTurn(latest, start)) return review.notify(t("writeTarget.unknown"), "error");
	if (latest.occupied) return review.notify(t("writeTarget.draftBusy"), "error");
	const { text, target } = localDraft(approval);
	review.fill(text, target);
	review.notify(t("writeTarget.ready"), "success");
}

// 只翻译产品文案。不能因语言变化而重写用于授权、重连和远程核验的 ID 或 Function 定义。
export function localToolInfo(item: CatalogTool) {
	switch (item.kind) {
		case "file": {
			const id = fileTools.find((name) => name === item.id);
			return id
				? { label: t(`localTools.builtins.${id}`), description: t(`localTools.builtins.${id}Hint`) }
				: { label: item.label, description: item.description };
		}
		case "shell":
			return {
				label: t("localTools.builtins.shell"),
				description: t("localTools.builtins.shellHint", {
					interpreter: item.interpreter ?? t("localTools.builtins.systemShell"),
				}),
			};
		case "mcp":
			return { label: item.title ?? item.label, description: item.summary || t("localTools.mcpHint") };
		case "skill": {
			const name = item.title ?? item.label;
			const source =
				item.source === "user"
					? t("localTools.userSource")
					: item.source === "project"
						? t("localTools.projectSource")
						: t("localTools.manualSource");
			return {
				label: item.source
					? t("localTools.skillLabel", { name, source: [source, item.directory].filter(Boolean).join(" ") })
					: name,
				description: item.summary || t("localTools.skillHint"),
			};
		}
	}
}

/** 只筛选展示列表，保存时始终使用完整勾选集合。来源信息与工具标签保持一致。 */
export function localExtensionGroups(tools: CatalogTool[], queries: Record<"mcp" | "skill", string>) {
	return (["mcp", "skill"] as const).map((kind) => {
		const query = queries[kind].trim().toLowerCase();
		const group = tools.filter((tool) => tool.kind === kind);
		const matches = group.flatMap((tool) => {
			const info = localToolInfo(tool);
			// 旧宿主可能只提供 label 和 description。来源同时支持界面译名和目录标记。
			const fields = [info.label, info.description, tool.label, tool.description, tool.source, tool.directory];
			if (query && !fields.some((value) => value?.toLowerCase().includes(query))) return [];
			return [{ ...tool, ...info }];
		});
		return { kind, total: group.length, tools: matches };
	});
}

export function localCallLabel(state: LocalToolsState, name: string) {
	const item = state.tools.find((tool) => tool.functionNames?.includes(name) || `kit_local_${tool.id}` === name);
	return item ? localToolInfo(item).label : name;
}

export function localDiagnostics(state: LocalToolsState) {
	if (!state.issues?.length) return state.diagnostics.length ? t("localTools.issues.discovery") : "";
	return state.issues
		.map(({ code, name }) => {
			switch (code) {
				case "mcpConfig":
					return t("localTools.issues.mcpConfig");
				case "mcpUnavailable":
					return t("localTools.issues.mcpUnavailable", { name: name || t("localTools.mcp") });
				case "skillDirectory":
					return t("localTools.issues.skillDirectory");
				case "skillUnreadable":
					return t("localTools.issues.skillUnreadable", { name: name || t("localTools.skill") });
				default:
					return t("localTools.issues.discovery");
			}
		})
		.join("\n");
}

export function localToolError({ errorCode }: LocalToolsState) {
	if (errorCode === "unsupported") return i18n.t("serverErrors.localToolsUnsupported");
	return !errorCode || errorCode === "failed" ? t("localTools.failed") : t(`localTools.errors.${errorCode}`);
}

// 只合并已知的基础能力，避免宿主新增工具时自动扩大权限。
const fileTools = ["read", "list", "glob", "grep", "write", "edit"] as const;
function isBuiltin(tool: CatalogTool) {
	return (
		(tool.kind === "file" && fileTools.some((id) => id === tool.id)) || (tool.kind === "shell" && tool.id === "shell")
	);
}

/** 新连接整体启用文件和终端。打开旧会话的设置只回显原授权，不能静默补开写入或终端。 */
export function suggestedTools(state: LocalToolsState) {
	if (state.enabled) return state.ids;
	return state.tools.filter(isBuiltin).map((item) => item.id);
}

/** 更换扩展来源时，同名 MCP 和手动 Skill 可能指向另一份配置或目录。 */
export function selectionAfterConnect(state: LocalToolsState, picker: DesktopPicker | undefined, selected: string[]) {
	if (!picker || picker === "configure") return suggestedTools(state);
	const previous = new Set(selected);
	return state.tools
		.filter((tool) => {
			if (isBuiltin(tool)) return true;
			if (picker === "mcpConfig" && tool.kind === "mcp") return false;
			if (picker === "skillsDir" && tool.kind === "skill" && tool.source === "manual") return false;
			return (tool.kind === "mcp" || tool.kind === "skill") && previous.has(tool.id);
		})
		.map((tool) => tool.id);
}

export function localSelectionSummary(state: LocalToolsState, selected: string[]) {
	const ids = new Set(selected);
	const included = state.tools.filter((tool) => isBuiltin(tool) && ids.has(tool.id));
	return {
		builtins:
			included.length === fileTools.length + 1
				? t("localTools.included")
				: included.map((tool) => localToolInfo(tool).label).join(" · "),
		extensions: ids.size - included.length,
		// 宿主 bind 的 256 项上限也包括基础工具，避免保存时才触发通用连接错误。
		overLimit: ids.size > 256,
	};
}

export function canGrantLocal(state: LocalToolsState, locked?: boolean) {
	return localToolsActive(state) && !locked && !state.busy && !state.running && !state.error && !state.errorCode;
}

export function grantDialog(
	mode: "turn" | "session",
	translate: (
		key: `localTools.${"confirmTurn" | "confirmSession" | "turnHint" | "sessionHint" | "grantScope" | "warning" | "protectedNote" | "allowTurn" | "allowSession"}`,
	) => string,
) {
	return {
		title: translate(mode === "turn" ? "localTools.confirmTurn" : "localTools.confirmSession"),
		body: [
			translate(`localTools.${mode}Hint`),
			translate("localTools.grantScope"),
			translate("localTools.warning"),
			translate("localTools.protectedNote"),
		].join("\n\n"),
		confirmLabel: translate(mode === "turn" ? "localTools.allowTurn" : "localTools.allowSession"),
		danger: false,
	};
}

export function permissionMode(state: LocalToolsState): "ask" | "turn" | "session" {
	return state.permission ?? (state.automatic ? "session" : "ask");
}

export function canConfigureLocalTools(state: LocalToolsState) {
	return state.errorCode !== "unsupported" && state.errorCode !== "targetChanged";
}

/** 宿主正常只返回目录名。兼容旧宿主的路径格式，不在按钮、提示和审批卡展示父目录。 */
export function localWorkspaceName(state: Pick<LocalToolsState, "workspace">) {
	const name = state.workspace
		.replaceAll("\\", "/")
		.split("/")
		.filter(Boolean)
		.at(-1)
		?.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "");
	return name && !/^(?:\.{1,2}|[a-z]:)$/iu.test(name) ? name : "";
}

/** 独立桌面目录由主进程按会话和共享目标授权，不接受普通工作区的自动执行设置。 */
export function isSkydiveWorkspace(state: Pick<LocalToolsState, "tools">) {
	return state.tools.some((t) => t.id === "skydive_task");
}

export function localToolsActive(state: LocalToolsState) {
	return state.connected && state.enabled && !state.awaitingConnection && canConfigureLocalTools(state);
}

export function enabledLocalWorkspace(state: LocalToolsState) {
	return localToolsActive(state) ? localWorkspaceName(state) : "";
}

export function localToolWaiting(state: LocalToolsState) {
	if (state.error || state.errorCode) return localToolError(state);
	switch (state.waitingReason) {
		case "catalog":
			return t("localTools.waitingCatalog");
		case "direct":
			return t("localTools.waitingDirect");
		case "unbound":
			return t("localTools.waitingUnbound");
		default:
			return t("localTools.waiting");
	}
}

export function localToolStatus(state: LocalToolsState) {
	if (state.errorCode === "unsupported") return "unsupported";
	if (state.errorCode === "targetChanged") return "paused";
	if (state.error || state.errorCode) return "error";
	if (state.running) return "running";
	if (state.pending) return "approval";
	if (state.awaitingConnection && state.waitingReason === "catalog") return "authorize";
	if (state.awaitingConnection) return state.waitingReason ? "resend" : "reconnect";
	if (state.enabled) return "enabled";
	if (state.connected) return "connected";
	return "title";
}
