import { createBrowserClient, createIndexedDBInvocationStore } from "./sdk.mjs";

const $ = (id) => document.getElementById(id);
const toolsPage = new URLSearchParams(location.search).get("role") === "tools";
const { centerUrl } = await (await fetch("/config.json")).json();
const deviceKey = `collaboration-demo:${centerUrl}:${toolsPage ? "tools" : "chat"}`;
const credentialStore = {
	load: () => JSON.parse(sessionStorage.getItem(deviceKey) ?? "null") ?? undefined,
	save: (credential) => sessionStorage.setItem(deviceKey, JSON.stringify(credential)),
};
const error = (failure) => {
	$("error").textContent = failure.message;
};
let journal;
function receipts() {
	journal ??= createIndexedDBInvocationStore(`${deviceKey}:${client.device.deviceId}`);
	return journal;
}
let workspace;
const client = createBrowserClient({
	baseUrl: centerUrl,
	credentialStore,
	invocationStore: {
		read: (id) => receipts().read(id),
		claim: (id) => receipts().claim(id),
		complete: (id, result) => receipts().complete(id, result),
	},
	onError: error,
	onConnectionState: (state) => {
		$("status").textContent = state;
	},
});
let stopWatching;
let registration;
let sessionId = sessionStorage.getItem(`${deviceKey}:session`);
const pageTool = {
	name: "read_page_filter",
	description: "读取当前网页选中的财务对账期间",
	inputSchema: { type: "object", additionalProperties: false },
	annotations: { readOnlyHint: true },
	execute: () => ({ period: $("period").value }),
};

async function register() {
	await registration?.dispose();
	registration = await client.registerTool(pageTool, { webMcp: $("webmcp").checked });
	$("tool-status").textContent = `网页工具已登记，WebMCP: ${registration.webMcp}`;
}
function selectSession(id) {
	stopWatching?.();
	sessionId = id;
	sessionStorage.setItem(`${deviceKey}:session`, id);
	$("session-id").value = id;
	$("messages").textContent = "";
	stopWatching = client.watchSession(id, ({ items, liveEvents }) => {
		const history = items.map((item) => `${item.role ?? ""} ${item.content?.map((part) => part.text).join("") ?? ""}`);
		const live = liveEvents.map((event) => event.delta?.content?.text ?? "").join("");
		$("messages").textContent = [...history, live].filter(Boolean).join("\n");
	});
}
async function connect(credential) {
	$("error").textContent = "";
	if (toolsPage && !registration) await register();
	await client.connect(credential);
	if (!toolsPage && sessionId && !stopWatching) selectSession(sessionId);
}
function submit(id, run) {
	$(id).addEventListener("submit", (event) => {
		event.preventDefault();
		void run().catch(error);
	});
}
submit("pair", async () => {
	await connect(await client.pair($("code").value, toolsPage ? "财务网页" : "浏览器聊天页"));
	$("code").value = "";
});
$("disconnect").onclick = () => {
	void client.disconnect();
	if (workspace) {
		workspace = undefined;
		$("revoke-directory").disabled = true;
		$("workspace-status").textContent = "已撤销目录授权。";
	}
};
$("reconnect").onclick = () => {
	void connect().catch(error);
};
$("tools").hidden = !toolsPage;
$("chat").hidden = toolsPage;
if (toolsPage) {
	if (typeof window.showDirectoryPicker !== "function") {
		$("choose-directory").disabled = true;
		$("workspace-status").textContent = "当前浏览器无法选择本地目录。";
	}
	submit("workspace", async () => {
		if (client.connectionState !== "connected") throw new Error("请先连接协同中心。");
		const sessionId = $("workspace-session").value.trim();
		const access = $("allow-write").checked ? "readwrite" : "read";
		let directoryHandle;
		try {
			directoryHandle = await window.showDirectoryPicker({ mode: access });
		} catch (failure) {
			if (failure.name === "AbortError") return;
			throw failure;
		}
		const previous = workspace;
		workspace = await client.registerLocalTools({ sessionId, directoryHandle, access });
		await previous?.dispose();
		$("revoke-directory").disabled = false;
		$("workspace-status").textContent = `${directoryHandle.name} · ${workspace.names.join("、")}`;
	});
	$("revoke-directory").onclick = () => {
		void (async () => {
			await workspace?.dispose();
			workspace = undefined;
			$("revoke-directory").disabled = true;
			$("workspace-status").textContent = "已撤销目录授权。";
		})().catch(error);
	};
	$("heading").textContent = "财务网页 · 网页工具";
	$("webmcp").onchange = () => {
		void register().catch(error);
	};
} else {
	$("new-session").onclick = async () => {
		try {
			selectSession((await client.createSession()).id);
		} catch (failure) {
			error(failure);
		}
	};
	submit("open-session", async () => selectSession($("session-id").value.trim()));
	submit("send", async () => {
		if (!sessionId) throw new Error("先新建或打开会话。");
		const commandId = crypto.randomUUID();
		try {
			await client.sendMessage(sessionId, commandId, $("message").value);
		} catch (failure) {
			const status = await client.getCommand(sessionId, commandId).catch(() => undefined);
			throw new Error(status ? `消息状态: ${status.status}` : failure.message);
		}
	});
	async function showApprovals() {
		const jobs = await (await fetch("/pending.json")).json();
		const ids = JSON.stringify(
			jobs.map(({ id, arguments: args, workspace, preview }) => [id, args, workspace, preview]),
		);
		if ($("approvals").dataset.ids === ids) return;
		$("approvals").dataset.ids = ids;
		$("approvals").replaceChildren(
			...jobs.map((job) => {
				const card = document.createElement("article");
				const detail = document.createElement("pre");
				const lines = [`${job.deviceLabel ?? job.device_id} · ${job.tool_name}`];
				if (job.workspace) lines.push(`工作区　${job.workspace}`);
				if (job.workspace && job.tool_name === "local_bash" && job.arguments) {
					const { command, cwd } = job.preview ?? job.arguments;
					lines.push(`命令　${command ?? "无法取得命令"}`, `起始目录　${cwd ?? "."}`);
				}
				lines.push(JSON.stringify(job.arguments, null, 2));
				detail.textContent = lines.join("\n");
				card.append(detail);
				for (const [action, title] of [
					["approve", "批准"],
					["deny", "拒绝"],
				]) {
					const button = document.createElement("button");
					button.type = "button";
					button.textContent = `${title} ${job.tool_name}`;
					button.disabled =
						action === "approve" &&
						(job.arguments == null ||
							(job.workspace && job.tool_name === "local_bash" && job.arguments.action === "stop" && !job.preview));
					button.onclick = async () => {
						button.disabled = true;
						try {
							const outcome = await fetch(`/${action}/${job.id}`, { method: "POST" });
							if (!outcome.ok) throw new Error("审批未成功。");
							await showApprovals();
						} catch (failure) {
							button.disabled = false;
							error(failure);
						}
					};
					card.append(button);
				}
				return card;
			}),
		);
	}
	setInterval(() => {
		void showApprovals().catch(error);
	}, 500);
}
if (credentialStore.load()) void connect().catch(error);
