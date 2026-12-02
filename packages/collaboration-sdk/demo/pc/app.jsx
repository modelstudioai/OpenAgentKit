import { createBrowserClient } from "@openagentkit/collaboration-sdk/browser";
import { Chat } from "@openagentpack/kit-chat-ui";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { asMessages } from "../chat-messages.mjs";
import "./styles.css";

const strings = {
	disconnected: "未连接",
	connecting: "连接中",
	connected: "已连接",
	reconnecting: "重连中",
};
const mobile = new URLSearchParams(location.search).get("device") === "ios" ? "iOS" : "Android";
const destination = mobile === "iOS" ? "待办清单-iOS.md" : "待办清单.md";
const sample = `读取 ${mobile} 授权目录的交接记录.txt，整理待办并写回${destination}。如果文件已存在，另选未使用的文件名。`;
const button = "rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] px-3 py-2 text-sm disabled:opacity-50";
const input =
	"w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-3 py-2 text-sm";

async function request(path, init) {
	const response = await fetch(path, init);
	if (!response.ok) throw new Error(`请求失败（${response.status}）`);
	return response.status === 204 ? undefined : response.json();
}

function BashApprovalInput({ args, command, cwd }) {
	return (
		<dl className="my-3 grid gap-2 text-sm">
			<dt className="font-medium">操作</dt>
			<dd>
				{args.action === "stop"
					? "停止后台任务"
					: args.run_in_background || args.action === "start"
						? "启动后台任务"
						: "执行命令"}
			</dd>
			<dt className="font-medium">命令</dt>
			<dd className="whitespace-pre-wrap break-words font-mono">{command}</dd>
			<dt className="font-medium">起始目录</dt>
			<dd className="break-words font-mono">{cwd ?? "."}</dd>
			{typeof args.job_id === "string" && (
				<>
					<dt>任务 ID</dt>
					<dd className="break-words font-mono">{args.job_id}</dd>
				</>
			)}
			{typeof args.timeout_ms === "number" && (
				<>
					<dt>超时（毫秒）</dt>
					<dd>{args.timeout_ms}</dd>
				</>
			)}
			{typeof args.port === "number" && (
				<>
					<dt>预期端口</dt>
					<dd>{args.port}</dd>
				</>
			)}
		</dl>
	);
}

function ApprovalInput({ job }) {
	const args = job.arguments;
	const shell = job.preview ?? args;
	if (
		job.workspace &&
		args &&
		job.tool_name === "local_bash" &&
		typeof shell?.command === "string" &&
		(shell.cwd === undefined || typeof shell.cwd === "string")
	)
		return <BashApprovalInput args={args} command={shell.command} cwd={shell.cwd} />;
	if (job.tool_name === "write_text" && typeof args?.path === "string" && typeof args.text === "string") {
		return (
			<dl className="my-3 grid gap-2 text-sm">
				<dt className="font-medium">写入路径</dt>
				<dd className="break-words font-mono">{args.path}</dd>
				<dt className="font-medium">写入内容</dt>
				<dd className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg)] p-3">
					{args.text}
				</dd>
			</dl>
		);
	}
	return (
		<pre className="my-3 max-h-64 overflow-auto whitespace-pre-wrap break-words text-sm">
			{JSON.stringify(args, null, 2)}
		</pre>
	);
}

function Approval({ job, refresh }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	async function decide(action) {
		setBusy(true);
		setError("");
		try {
			await request(`/${action}/${job.id}`, { method: "POST" });
			await refresh();
		} catch (failure) {
			setError(failure.message);
			setBusy(false);
		}
	}
	return (
		<article className="mb-3 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] p-4">
			<h2 className="font-semibold">工具审批 · {job.deviceLabel ?? job.device_id}</h2>
			<p className="mt-1 text-sm">{job.tool_name}</p>
			{job.workspace && <p className="break-words text-sm">工作区 · {job.workspace}</p>}
			<ApprovalInput job={job} />
			{error && (
				<p role="alert" className="text-[var(--kit-danger)]">
					{error}
				</p>
			)}
			<div className="flex justify-end gap-2">
				<button
					type="button"
					aria-label={`拒绝 ${job.tool_name}`}
					className={button}
					disabled={busy}
					onClick={() => void decide("deny")}
				>
					拒绝
				</button>
				<button
					type="button"
					aria-label={`批准 ${job.tool_name}`}
					className={`${button} bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]`}
					disabled={
						busy ||
						job.arguments == null ||
						(job.workspace && job.tool_name === "local_bash" && job.arguments.action === "stop" && !job.preview)
					}
					onClick={() => void decide("approve")}
				>
					批准
				</button>
			</div>
		</article>
	);
}

function App({ centerUrl, upstream, groupId }) {
	const key = `collaboration-pc:${centerUrl}:${groupId}`;
	const [status, setStatus] = useState("disconnected");
	const [error, setError] = useState("");
	const [code, setCode] = useState("");
	const [sessionId, setSessionId] = useState(sessionStorage.getItem(`${key}:session`));
	const [sessions, setSessions] = useState([]);
	const [view, setView] = useState();
	const [pending, setPending] = useState([]);
	const [sending, setSending] = useState(false);
	const [awaiting, setAwaiting] = useState(null);
	const client = useMemo(
		() =>
			createBrowserClient({
				baseUrl: centerUrl,
				credentialStore: {
					load: () => JSON.parse(sessionStorage.getItem(key) ?? "null") ?? undefined,
					save: (credential) => sessionStorage.setItem(key, JSON.stringify(credential)),
				},
				onConnectionState: setStatus,
				onError: (failure) => setError(failure.message),
			}),
		[centerUrl, key],
	);

	useEffect(() => {
		if (sessionStorage.getItem(key)) void client.connect().catch((failure) => setError(failure.message));
		return () => {
			void client.disconnect();
		};
	}, [client, key]);

	useEffect(() => {
		if (status === "connected")
			void client
				.listSessions()
				.then(setSessions)
				.catch((failure) => setError(failure.message));
	}, [status, client]);

	useEffect(() => {
		setView(undefined);
		if (!sessionId) {
			sessionStorage.removeItem(`${key}:session`);
			return;
		}
		sessionStorage.setItem(`${key}:session`, sessionId);
		return client.watchSession(sessionId, setView);
	}, [client, key, sessionId]);

	useEffect(() => {
		if (awaiting && view?.session.id === awaiting.id && view.session.version > awaiting.version) setAwaiting(null);
	}, [awaiting, view]);

	async function refreshPending() {
		setPending(await request("/pending.json"));
	}
	useEffect(() => {
		if (status !== "connected") return;
		let closed = false;
		async function refresh() {
			try {
				const jobs = await request("/pending.json");
				if (!closed) setPending(jobs);
			} catch (failure) {
				if (!closed) setError(failure.message);
			}
		}
		void refresh();
		const timer = setInterval(() => void refresh(), 750);
		return () => {
			closed = true;
			clearInterval(timer);
		};
	}, [status]);

	async function pair(event) {
		event.preventDefault();
		setError("");
		try {
			await client.connect(await client.pair(code.trim(), "PC Chat UI"));
			setCode("");
		} catch (failure) {
			setError(failure.message);
		}
	}

	async function newSession() {
		const created = await client.createSession();
		setSessions((previous) => [created, ...previous]);
		setSessionId(created.id);
		return created.id;
	}

	async function send(text) {
		if (sending) return;
		setSending(true);
		setError("");
		let id = sessionId;
		const command = crypto.randomUUID();
		try {
			id ??= await newSession();
			const version = view?.session.id === id ? view.session.version : -1;
			await client.sendMessage(id, command, text);
			setAwaiting({ id, version });
		} catch (failure) {
			const outcome = id && (await client.getCommand(id, command).catch(() => undefined));
			setError(outcome?.status === "sending" ? "消息受理状态未确认，请查看会话更新。" : failure.message);
			throw failure;
		} finally {
			setSending(false);
		}
	}

	const current = view?.session.id === sessionId ? view : undefined;
	const approvals = status === "connected" ? pending.filter((job) => job.session_id === sessionId) : [];
	const turn = current?.session.status;
	const running = turn === "running" || turn === "requires_action";
	return (
		<div className="flex h-dvh flex-col bg-[var(--kit-bg)] text-[var(--kit-fg)]">
			<header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--kit-border)] px-4 py-3 md:px-6">
				<h1 className="font-semibold">OpenAgentKit · 端云协同</h1>
				<span role="status" className="text-sm text-[var(--kit-fg-muted)]">
					{upstream} · {strings[status] ?? status}
				</span>
			</header>
			<div className="flex min-h-0 flex-1 flex-col md:flex-row">
				<aside className="flex shrink-0 flex-col gap-3 border-b border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] p-4 md:w-64 md:overflow-y-auto md:border-r md:border-b-0">
					{status === "disconnected" && (
						<form className="flex items-center gap-2" onSubmit={pair}>
							<input
								aria-label="设备配对码"
								className={input}
								value={code}
								onChange={(e) => setCode(e.target.value)}
								required
							/>
							<button type="submit" className={`${button} shrink-0`}>
								配对
							</button>
						</form>
					)}
					<button
						type="button"
						className={button}
						disabled={status !== "connected"}
						onClick={() => void newSession().catch((failure) => setError(failure.message))}
					>
						新建会话
					</button>
					<label className="text-sm">
						当前会话
						<select
							className={`${input} mt-1`}
							aria-label="当前会话"
							value={sessionId ?? ""}
							onFocus={() => {
								if (status === "connected")
									void client
										.listSessions()
										.then(setSessions)
										.catch((failure) => setError(failure.message));
							}}
							onChange={(e) => setSessionId(e.target.value || null)}
						>
							<option value="">选择会话</option>
							{sessions.map((item) => (
								<option key={item.id} value={item.id} title={item.id}>
									{item.id.slice(0, 8)}
								</option>
							))}
						</select>
					</label>
					{error && (
						<p role="alert" className="break-words text-sm text-[var(--kit-danger)]">
							{error}
						</p>
					)}
				</aside>
				<main className="flex min-h-0 min-w-0 flex-1">
					<Chat
						variant="workspace"
						messages={asMessages(current)}
						scrollKey={sessionId}
						turnRunning={running}
						sending={sending || awaiting?.id === sessionId}
						canSend={status === "connected" && !running && !sending && awaiting?.id !== sessionId}
						composerDisabled={status !== "connected"}
						onSend={send}
						onStop={
							sessionId
								? () =>
										client
											.cancel(sessionId, crypto.randomUUID())
											.then(() => {})
											.catch((failure) => setError(failure.message))
								: undefined
						}
						approvals={
							approvals.length
								? approvals.map((job) => <Approval key={job.id} job={job} refresh={refreshPending} />)
								: undefined
						}
						empty={
							<div className="p-8 text-center">
								<h2 className="mb-2 text-lg font-semibold">{mobile} 文件协同</h2>
								<p className="mx-auto max-w-md text-sm text-[var(--kit-fg-muted)]">
									{mobile === "iOS" ? "iOS 开启文件工具并保持 App 在前台" : "Android 开启后台工具"}后，在 PC
									新建会话并发送文件请求。
								</p>
								<button
									type="button"
									className={`${button} mt-4`}
									disabled={status !== "connected" || sending}
									onClick={() => void send(sample).catch(() => {})}
								>
									读取交接记录并写回待办
								</button>
							</div>
						}
					/>
				</main>
			</div>
		</div>
	);
}

const root = createRoot(document.getElementById("root"));
request("/config.json")
	.then((config) => root.render(<App {...config} />))
	.catch((failure) => root.render(<p role="alert">{failure.message}</p>));
