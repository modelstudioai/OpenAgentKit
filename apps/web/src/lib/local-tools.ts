import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { createLocalToolsController, type LocalToolsState } from "@openagentkit/sdk/sessions";
import i18n from "i18next";
import { desktopLocalTools } from "./host.ts";

export const DEFAULT_TOOLS_PORT = "47329";
export type DesktopPicker = "configure" | "mcpConfig" | "skillsDir" | "computerUse";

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

	async function prepare(port: string, code: string, picker: DesktopPicker = "configure") {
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
	let first: { id: string; ready: Promise<void> } | undefined;
	function prepareFirstSend(id: string) {
		// 导航会立即触发 select(id)。让 SDK 在同一调用栈认领刚创建的会话，避免草稿授权被丢弃或误传给旧会话。
		first = { id, ready: controller.beforeSend(id) };
		void first.ready.catch(() => undefined);
	}
	async function beforeSend(id: string) {
		const pending = first;
		first = undefined;
		try {
			await (pending?.id === id ? pending.ready : controller.beforeSend(id));
		} catch (error) {
			if (controller.getSnapshot().errorCode === "unsupported")
				throw new LocalToolsSendError(t("localTools.unsupportedSend"));
			throw error;
		}
	}
	async function connect(port: string, code: string, picker?: DesktopPicker) {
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
	return { desktop: host.desktop, controller, command, connect, disconnect, listen, prepareFirstSend, beforeSend };
}

export type LocalWorkspace = ReturnType<typeof createLocalWorkspace>;

type CatalogTool = LocalToolsState["tools"][number];
const t = i18n.getFixedT(null, "chat");

// 只翻译产品文案。不能因语言变化而重写用于授权、重连和远程核验的 ID 或 Function 定义。
export function localToolInfo(item: CatalogTool) {
	switch (item.kind) {
		case "file":
			switch (item.id) {
				case "read":
					return { label: t("localTools.builtins.read"), description: t("localTools.builtins.readHint") };
				case "list":
					return { label: t("localTools.builtins.list"), description: t("localTools.builtins.listHint") };
				case "glob":
					return { label: t("localTools.builtins.glob"), description: t("localTools.builtins.globHint") };
				case "grep":
					return { label: t("localTools.builtins.grep"), description: t("localTools.builtins.grepHint") };
				case "write":
					return { label: t("localTools.builtins.write"), description: t("localTools.builtins.writeHint") };
				case "edit":
					return { label: t("localTools.builtins.edit"), description: t("localTools.builtins.editHint") };
				default:
					return { label: item.label, description: item.description };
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

export function localToolError(state: LocalToolsState) {
	switch (state.errorCode) {
		case "unsupported":
			return i18n.t("serverErrors.localToolsUnsupported");
		case "stale":
			return t("localTools.errors.stale");
		case "remote":
			return t("localTools.errors.remote");
		case "receipt":
			return t("localTools.errors.receipt");
		case "execution":
			return t("localTools.errors.execution");
		default:
			return t("localTools.failed");
	}
}

/** 只预选无须确认的本地文件读取能力，扩展与写入由用户独立勾选。 */
export function suggestedTools(state: LocalToolsState) {
	if (state.enabled) return state.ids;
	return state.tools.filter((item) => item.kind === "file" && !item.confirmation).map((item) => item.id);
}

/** 首次连接才预选。更换扩展来源时，同名 MCP 和手动 Skill 可能指向另一份配置或目录。 */
export function selectionAfterConnect(state: LocalToolsState, picker: DesktopPicker | undefined, selected: string[]) {
	if (!picker || picker === "configure") return suggestedTools(state);
	const previous = new Set(selected);
	return state.tools
		.filter((tool) => {
			if (picker === "mcpConfig" && tool.kind === "mcp") return false;
			if (picker === "skillsDir" && tool.kind === "skill" && tool.source === "manual") return false;
			return previous.has(tool.id);
		})
		.map((tool) => tool.id);
}

/** 同步撤回尚未提交的全自动选择和二次确认，避免快速恢复时重新显示旧授权。 */
export function onAutomaticReset(controller: LocalWorkspace["controller"], reset: () => void): () => void {
	let previous = controller.getSnapshot();
	return controller.subscribe(() => {
		const current = controller.getSnapshot();
		if (
			(previous.automatic && !current.automatic) ||
			(previous.connected && !current.connected) ||
			(!previous.error && current.error)
		)
			reset();
		previous = current;
	});
}

export function localToolStatus(state: LocalToolsState) {
	if (state.errorCode === "unsupported") return "unsupported";
	if (state.error) return "error";
	if (state.running) return "running";
	if (state.pending) return "approval";
	if (state.enabled) return state.automatic ? "automatic" : "enabled";
	if (state.connected) return "connected";
	return state.awaitingConnection ? "reconnect" : "title";
}
