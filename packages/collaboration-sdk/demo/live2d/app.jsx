import { createBrowserClient } from "@openagentkit/collaboration-sdk/browser";
import { Chat } from "@openagentpack/kit-chat-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { asMessages } from "../chat-messages.mjs";
import { baseMotions, extraMotions, motions, mountAvatar } from "./avatar.mjs";
import { finalReply } from "./reply.mjs";
import { createSpeechPlayer } from "./speech.mjs";
import "./styles.css";

const connectionLabels = {
	disconnected: "未配对",
	connecting: "连接中",
	connected: "已连接",
	reconnecting: "正在重连",
};
const speechLabels = {
	off: "语音未开启",
	ready: "语音已开启",
	loading: "正在合成语音",
	playing: "正在播放",
	paused: "已暂停",
	error: "语音播放失败，可重试",
};
const buttonClass =
	"rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg)] px-3 py-2 text-sm hover:bg-[var(--kit-bg-subtle)] disabled:opacity-50";

const baseMotionDescription =
	"立刻在用户看得到的 Live2D 角色上播放一个回应动作。listen 表示倾听，comfort 表示温柔安慰，encourage 表示鼓励，reflect 表示思考。";
const extraMotionDescription =
	"play_live2d_motion 的补充动作。surprised 表示惊讶，happy 表示庆祝，downcast 表示低头沉静，relax 表示放松摇摆。";
const motionStates = { playing: "播放中", finished: "已播完", replaced: "已切换" };

function useAvatar(client, session, player, setError) {
	const canvas = useRef(null);
	const [activity, setActivity] = useState([]);
	const [ready, setReady] = useState(false);
	useEffect(() => {
		const lifetime = new AbortController();
		const { signal } = lifetime;
		function finishMotion() {
			setActivity((previous) =>
				previous[0]?.status === "playing" ? [{ ...previous[0], status: "finished" }, ...previous.slice(1)] : previous,
			);
		}
		async function prepare() {
			const avatar = await mountAvatar(canvas.current, player.readMouth, signal, finishMotion);
			const register = (name, description, options) =>
				client.registerTool(
					{
						name,
						description,
						inputSchema: {
							type: "object",
							properties: { motion: { type: "string", enum: Object.keys(options) } },
							required: ["motion"],
							additionalProperties: false,
						},
						async execute({ motion }, { signal: callSignal, invocation }) {
							callSignal.throwIfAborted();
							if (!invocation || session.current !== invocation.sessionId) {
								throw new Error("Live2D 会话已切换");
							}
							if (!Object.hasOwn(options, motion)) throw new Error("Live2D 动作未注册");
							await avatar.play(motion);
							const { invocationId, sessionId } = invocation;
							setActivity((previous) => [
								{ id: invocationId, sessionId, motion, status: "playing" },
								...previous
									.filter((entry) => entry.sessionId === sessionId)
									.slice(0, 3)
									.map((entry) => (entry.status === "playing" ? { ...entry, status: "replaced" } : entry)),
							]);
							return { motion, started: true };
						},
					},
					{ approval: false, signal },
				);
			await register("play_live2d_motion", baseMotionDescription, baseMotions);
			await register("play_live2d_motion_extra", extraMotionDescription, extraMotions);
			setReady(true);
		}
		void prepare().catch((failure) => {
			if (!signal.aborted) setError(failure.message);
		});
		return () => lifetime.abort();
	}, [client, player, session, setError]);
	return { canvas, activity, ready };
}

function MotionActivity({ activity, active }) {
	return (
		<section aria-labelledby="motion-heading" className="space-y-2 border-t border-[var(--kit-border)] pt-3">
			<h2 id="motion-heading" className="text-sm font-semibold">
				角色动作
			</h2>
			<p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
				<span className="text-[var(--kit-fg-muted)]">当前动作</span>
				<span className={active ? "font-medium text-[var(--kit-accent)]" : ""}>
					{active ? motions[active.motion].label : "待机"}
				</span>
			</p>
			{activity.length > 0 && (
				<ol aria-label="最近执行" className="flex flex-wrap gap-1.5">
					{activity.map(({ id, motion, status }) => (
						<li
							key={id}
							className="flex gap-2 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] px-2 py-1 text-xs"
						>
							<span>{motions[motion].label}</span>
							<span className="text-[var(--kit-fg-muted)]">{motionStates[status]}</span>
						</li>
					))}
				</ol>
			)}
		</section>
	);
}

function VoiceControls({ player, speech, lastReply, onEnable }) {
	return (
		<div className="flex flex-wrap items-center gap-2">
			{speech === "off" ? (
				<button type="button" className={buttonClass} onClick={onEnable}>
					开启语音
				</button>
			) : (
				<>
					{(speech === "playing" || speech === "paused") && (
						<button type="button" className={buttonClass} onClick={() => void player.togglePause()}>
							{speech === "playing" ? "暂停语音" : "继续播放"}
						</button>
					)}
					<button
						type="button"
						className={buttonClass}
						disabled={!lastReply || speech === "loading"}
						onClick={() => void player.play(lastReply)}
					>
						{speech === "error" ? "重试播放" : "重播回复"}
					</button>
					<button type="button" className={buttonClass} onClick={onEnable}>
						关闭语音
					</button>
				</>
			)}
			<span role="status" className="text-sm text-[var(--kit-fg-muted)]">
				{speechLabels[speech]}
			</span>
		</div>
	);
}

function App({ centerUrl, groupId }) {
	const key = `live2d-demo:${centerUrl}:${groupId}`;
	const [connection, setConnection] = useState("disconnected");
	const [code, setCode] = useState("");
	const [error, setError] = useState("");
	const [sessionId, setSessionId] = useState(() => sessionStorage.getItem(`${key}:session`));
	const session = useRef(sessionId);
	const pendingTurn = useRef(null);
	const [view, setView] = useState();
	const [busy, setBusy] = useState(false);
	const [speech, setSpeech] = useState("off");
	const voiceEnabled = useRef(false);
	const player = useMemo(() => createSpeechPlayer(setSpeech), []);
	const client = useMemo(
		() =>
			createBrowserClient({
				baseUrl: centerUrl,
				credentialStore: {
					load: () => JSON.parse(sessionStorage.getItem(key) ?? "null") ?? undefined,
					save: (credential) => sessionStorage.setItem(key, JSON.stringify(credential)),
				},
				onConnectionState: setConnection,
				onError: (failure) => setError(failure.message),
			}),
		[centerUrl, key],
	);
	const avatar = useAvatar(client, session, player, setError);

	useEffect(() => {
		if (avatar.ready && sessionStorage.getItem(key)) {
			void client.connect().catch((failure) => setError(failure.message));
		}
	}, [avatar.ready, client, key]);
	useEffect(
		() => () => {
			void client.disconnect();
			player.dispose();
		},
		[client, player],
	);

	useEffect(() => {
		if (!sessionId) return;
		return client.watchSession(sessionId, setView);
	}, [client, sessionId]);

	const current = view?.session.id === sessionId ? view : undefined;
	const status = current?.session.status;
	const generating = ["running", "requires_action", "creating"].includes(status);
	const lastReply = finalReply(current);
	useEffect(() => {
		const turn = pendingTurn.current;
		if (!turn || turn.id !== sessionId) return;
		if (status === "failed") {
			pendingTurn.current = null;
			setBusy(false);
			setError("这轮回复未完成，可以再试一次。");
			return;
		}
		const reply = finalReply(current, turn.before);
		if (!reply) return;
		pendingTurn.current = null;
		setBusy(false);
		if (voiceEnabled.current) void player.play(reply);
	}, [current, player, sessionId, status]);

	async function toggleVoice() {
		if (voiceEnabled.current) {
			voiceEnabled.current = false;
			player.stop();
			setSpeech("off");
			return;
		}
		try {
			await player.enable();
			voiceEnabled.current = true;
		} catch {
			setError("无法开启音频，请检查浏览器的声音权限。");
		}
	}

	async function pair(event) {
		event.preventDefault();
		setError("");
		try {
			await client.connect(await client.pair(code, "Live2D 树洞"));
			setCode("");
		} catch (failure) {
			setError(failure.message);
		}
	}

	function select(id) {
		session.current = id;
		setSessionId(id);
		if (id) sessionStorage.setItem(`${key}:session`, id);
		else sessionStorage.removeItem(`${key}:session`);
	}

	async function send(text) {
		if (pendingTurn.current || busy) return;
		setError("");
		pendingTurn.current = { id: null };
		setBusy(true);
		if (voiceEnabled.current) player.stop();
		const command = crypto.randomUUID();
		let id = sessionId;
		try {
			if (!id) {
				id = (await client.createSession()).id;
				select(id);
			}
			pendingTurn.current = { id, before: new Set(current?.items.map((item) => item.id)) };
			await client.sendMessage(id, command, text);
		} catch (failure) {
			const outcome = id && (await client.getCommand(id, command).catch(() => null));
			if (outcome?.status === "accepted" || outcome?.status === "sending") {
				setError("消息还在处理中，请查看会话更新。");
				return;
			}
			pendingTurn.current = null;
			setBusy(false);
			setError(failure.message);
			throw failure;
		}
	}

	async function cancel() {
		if (!sessionId) return;
		try {
			await client.cancel(sessionId, crypto.randomUUID());
			pendingTurn.current = null;
			setBusy(false);
		} catch (failure) {
			setError(failure.message);
		}
	}

	function reset() {
		pendingTurn.current = null;
		if (voiceEnabled.current) player.stop();
		select(null);
		setError("");
	}

	const canSend = avatar.ready && connection === "connected" && (!sessionId || !!current);
	return (
		<div className="flex h-dvh flex-col bg-[var(--kit-bg)] text-[var(--kit-fg)]">
			<header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--kit-border)] px-4 py-3 md:px-6">
				<h1 className="text-lg font-semibold">树洞</h1>
				<div className="flex items-center gap-3">
					<span role="status" className="text-sm text-[var(--kit-fg-muted)]">
						Agents API · {connectionLabels[connection]}
					</span>
					<button type="button" className={buttonClass} disabled={!sessionId || busy || generating} onClick={reset}>
						新建对话
					</button>
				</div>
			</header>
			<div className="flex min-h-0 flex-1 flex-col lg:flex-row">
				<aside className="flex shrink-0 flex-col border-b border-[var(--kit-border)] lg:w-[42%] lg:border-r lg:border-b-0">
					<div className="live2d-stage relative h-[24dvh] min-h-32 flex-1 overflow-hidden">
						<canvas className="absolute inset-0 block" ref={avatar.canvas} role="img" aria-label="Live2D 角色 Haru" />
						{!avatar.ready && (
							<p
								className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-[var(--kit-fg-muted)]"
								role="status"
							>
								{error || "正在加载 Haru…"}
							</p>
						)}
					</div>
					<div className="space-y-3 border-t border-[var(--kit-border)] px-4 py-3 md:px-6">
						<span className="font-semibold">Haru</span>
						<VoiceControls player={player} speech={speech} lastReply={lastReply} onEnable={toggleVoice} />
						<MotionActivity
							active={avatar.activity.find((entry) => entry.status === "playing")}
							activity={avatar.activity.filter((entry) => entry.sessionId === sessionId)}
						/>
					</div>
				</aside>
				<main className="flex min-h-0 min-w-0 flex-1 flex-col">
					{connection === "disconnected" && (
						<form className="flex items-center gap-2 border-b border-[var(--kit-border)] px-4 py-3" onSubmit={pair}>
							<label htmlFor="live2d-code" className="shrink-0 text-sm">
								配对码
							</label>
							<input
								id="live2d-code"
								className="min-w-0 flex-1 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] px-3 py-2 text-sm"
								value={code}
								onChange={(e) => setCode(e.target.value)}
								required
							/>
							<button type="submit" className={buttonClass} disabled={!avatar.ready}>
								配对
							</button>
						</form>
					)}
					{error && avatar.ready && (
						<p role="alert" className="px-4 py-2 text-sm text-[var(--kit-danger)]">
							{error}
						</p>
					)}
					<div className="flex min-h-0 flex-1">
						<Chat
							variant="workspace"
							messages={asMessages(current)}
							scrollKey={sessionId}
							turnRunning={generating}
							sending={busy}
							canSend={canSend && !busy && !generating}
							composerDisabled={!canSend}
							onSend={send}
							onStop={generating ? cancel : undefined}
							empty={
								<div className="p-8 text-center">
									<h2 className="text-lg font-semibold">今天过得怎么样？</h2>
								</div>
							}
						/>
					</div>
				</main>
			</div>
		</div>
	);
}

const root = createRoot(document.getElementById("root"));
try {
	const response = await fetch("/config.json");
	if (!response.ok) throw new Error("无法连接本地 Demo");
	root.render(<App {...(await response.json())} />);
} catch {
	root.render(<p role="alert">无法连接本地 Demo，请检查启动状态。</p>);
}
