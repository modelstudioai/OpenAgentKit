import type { UseChatResult } from "@openagentkit/sdk/chat/hooks";
import { inferWriteTarget, type SkydiveResult } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import type { useSessionInbox } from "@openagentkit/sdk/sessions/hooks";
import { Badge, Button, Card, Input } from "@openagentpack/kit-chat-ui";
import {
	AudioLines,
	ChevronDown,
	Hand,
	Info,
	Link2,
	Mic,
	MicOff,
	Monitor,
	Play,
	ScreenShare,
	ScreenShareOff,
	ShieldCheck,
	ShieldQuestion,
	Unlink2,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type SkyCommand, type SkyEvent, type SkyState, skydiveHost } from "../../lib/host";
import { isSkydiveWorkspace, type LocalWorkspace } from "../../lib/local-tools";
import { createSkydiveMedia } from "../../lib/skydive-voice";
import { createDelegation, createVisionRequests, createVoiceContext } from "./skydive-runtime";
import { useSkydiveSteer } from "./use-screen-steer";
import type { Collaboration } from "./use-steer";

type Event = NonNullable<SkydiveResult["events"]>[number];
type Props = {
	client: KitClient;
	session: string;
	chat: UseChatResult;
	local: LocalWorkspace;
	queue: ReturnType<typeof useSessionInbox>;
	agent: string;
	delegate: (value: string) => Promise<boolean>;
	onCollaboration: (state: Collaboration) => void;
	openOnMount?: boolean;
	onOpened?: () => void;
};
const initial: SkyState = { source: "", automatic: false, summary: "", phase: "idle" };

function working(phase: string) {
	return ["running", "observing", "checking", "starting"].includes(phase);
}

// 鼠标按下与松开之间可能已切换接管代次。换目标时替换按钮，避免旧手势触发新命令。
function controlKey(state: SkyState, action: string) {
	return JSON.stringify([state.id, state.control, action]);
}

function taskAction(phase: string) {
	if (phase === "needs_input") return { op: "steer", label: "sky.answerResume" } as const;
	if (phase === "paused") return { op: "steer", label: "sky.adjustResume" } as const;
	if (working(phase)) return { op: "steer", label: "sky.adjust" } as const;
	return { op: "task", label: "sky.run" } as const;
}

function taskPrompt(phase: string) {
	if (phase === "needs_input") return "sky.answer";
	if (phase === "paused" || working(phase)) return "sky.adjustGoal";
	return "sky.goal";
}

function privacyHint(shortcut?: boolean) {
	if (shortcut === true) return "sky.privacy";
	if (shortcut === false) return "sky.privacyNoShortcut";
	return "sky.privacyButtonOnly";
}

function phaseLabel(phase: string) {
	if (phase === "failed") return "sky.error";
	if (phase === "idle") return;
	if (phase === "paused") return "sky.paused";
	if (phase === "needs_input") return "sky.needsInput";
	if (phase === "blocked") return "sky.blocked";
	if (working(phase)) return "sky.running";
	return phase === "completed" ? "sky.done" : "sky.stopped";
}
type Request = (cmd: SkyCommand) => Promise<unknown>;
function cloudReceipt(accepted: boolean, steering: boolean) {
	if (!accepted) return "投递未确认，请先核对会话，不要重发";
	// submit 只确认云端受理。语音工具不能据此断言引导已作用于原轮次。
	return steering ? "云端已受理请求，请先核对会话中的轮次和执行结果，不要重发" : "请求已投递，尚未确认执行";
}
async function cloudTask(p: Props, name: string, text: string) {
	if (!text) return "任务为空";
	if (p.chat.phase !== "running") {
		if (name === "steer" || !p.chat.canSend) return "当前没有可引导的任务，或正在等待审批";
		return (await p.delegate(text)) ? "已受理" : "未确认";
	}
	const steering = name === "steer";
	if (steering && !p.queue.steerReady) return "还未确认当前任务，未发送引导，请等待用户重新指示";
	if (!steering && p.queue.queueBlocked) return "当前任务完成前无法排队，请稍后再试";
	if (p.local.controller.getSnapshot().enabled && inferWriteTarget(text))
		return "请先在输入框确认写入范围，不能在运行中调整写入位置";
	const accepted = await p.queue.submit({ delivery: steering ? "steer" : "next_turn", text });
	return cloudReceipt(accepted, steering);
}
async function voiceTool(event: Event, p: Props, s: SkyState, request: Request) {
	const text = event.value.trim();
	switch (event.name) {
		case "delegate":
		case "steer":
			return cloudTask(p, event.name, text);
		case "status":
			return JSON.stringify({ desktop: s.phase, summary: s.summary, cloud: p.chat.phase });
		case "desktop":
		case "adjust":
		case "pause":
		case "resume": {
			const result = (await request({
				op: event.name === "desktop" ? "task" : event.name === "adjust" ? "steer" : event.name,
				text,
				id: s.id,
				control: s.control,
			})) as SkyState;
			return JSON.stringify({ phase: result.phase, summary: result.summary });
		}
		default:
			return "未支持";
	}
}

function SkyStatus({
	state,
	paused,
	busy,
	command,
	end,
	visible,
}: {
	state: SkyState;
	paused: boolean;
	busy: boolean;
	command: (op: string) => Promise<void>;
	end: () => void;
	visible: boolean;
}) {
	const { t } = useTranslation("chat");
	return (
		<>
			{state.source && (
				<Badge variant="secondary" className="min-w-0 max-w-48" title={state.source}>
					<Monitor aria-hidden="true" className="size-3.5 shrink-0" />
					<span className="truncate">{state.source}</span>
				</Badge>
			)}
			<div className="ml-auto flex items-center gap-1 empty:hidden">
				{(busy || paused) && (
					<Button
						key={controlKey(state, paused ? "resume" : "pause")}
						size="sm"
						className="shrink-0 font-semibold"
						onClick={() => void command(paused ? "resume" : "pause")}
					>
						{paused ? <Play aria-hidden="true" /> : <Hand aria-hidden="true" />}
						{t(paused ? "sky.resume" : "sky.pause")}
					</Button>
				)}
				{visible && (
					<Button size="xs" variant="ghost" onClick={end}>
						{t("sky.end")}
					</Button>
				)}
			</div>
		</>
	);
}
function SkyToolbar({
	agent,
	state,
	linked,
	locked,
	active,
	start,
	stopVoice,
	command,
}: {
	agent: string;
	state: SkyState;
	linked: boolean;
	locked: boolean;
	active: boolean;
	start: () => void;
	stopVoice: () => void;
	command: (op: string) => Promise<void>;
}) {
	const { t } = useTranslation("chat");
	return (
		<div className="flex flex-wrap items-center gap-1">
			<Button
				size="sm"
				variant="outline"
				className="max-w-full"
				aria-label={t("sky.switch")}
				aria-haspopup="dialog"
				title={agent}
				onClick={() => window.dispatchEvent(new Event("kit:sky-switch"))}
			>
				<span className="max-w-40 truncate">{agent}</span>
				<ChevronDown aria-hidden="true" />
			</Button>
			<Button
				key={active ? "mute" : "voice"}
				size="sm"
				variant={active ? "secondary" : "ghost"}
				onClick={active ? stopVoice : start}
			>
				{active ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
				{t(active ? "sky.mute" : "sky.voice")}
			</Button>
			<Button size="sm" variant="ghost" onClick={() => void command("share")}>
				<ScreenShare aria-hidden="true" />
				{t("sky.share")}
			</Button>
			{state.source && (
				<Button size="sm" variant="secondary" onClick={() => void command("unshare")}>
					<ScreenShareOff aria-hidden="true" />
					{t("sky.unshare")}
				</Button>
			)}
			<Button
				key={linked ? "unlink" : "link"}
				size="sm"
				variant={linked ? "secondary" : "ghost"}
				disabled={locked}
				onClick={() => void command("connect")}
			>
				{linked ? <Unlink2 aria-hidden="true" /> : <Link2 aria-hidden="true" />}
				{t(linked ? "sky.unlink" : "sky.link")}
			</Button>
			{state.source && (
				<Button
					key={controlKey(state, state.automatic ? "ask" : "auto")}
					size="sm"
					variant={state.automatic ? "secondary" : "ghost"}
					aria-pressed={state.automatic}
					onClick={() => void command("automatic")}
				>
					{state.automatic ? <ShieldCheck aria-hidden="true" /> : <ShieldQuestion aria-hidden="true" />}
					{t(state.automatic ? "sky.auto" : "sky.ask")}
				</Button>
			)}
		</div>
	);
}

function SkyFeedback({
	state,
	error,
	visionIssue,
	notice,
}: {
	state: SkyState;
	error: boolean;
	visionIssue: boolean;
	notice: string;
}) {
	const { t } = useTranslation("chat");
	const label = phaseLabel(state.phase);
	return (
		<>
			{notice && (
				<p className="text-[var(--kit-fg-muted)]">
					{/<\/?(?:tool_call\b|function\s*=|parameter\s*=)/i.test(notice) ? t("sky.transcriptUnavailable") : notice}
				</p>
			)}
			{error && label !== "sky.error" && <p role="alert">{t("sky.commandFailed")}</p>}
			{visionIssue && working(state.phase) && <p role="alert">{t("sky.visionIssue")}</p>}
			<div role="status" className="flex flex-wrap items-center gap-2 text-[var(--kit-fg-muted)] empty:hidden">
				{label === "sky.error" ? (
					<span className="text-[var(--kit-danger)]">{t(label)}</span>
				) : (
					label && <Badge variant="secondary">{t(label)}</Badge>
				)}
				{state.summary}
			</div>
		</>
	);
}

function ShareAlert({ syncFailed, retry }: { syncFailed: boolean; retry: () => void }) {
	const { t } = useTranslation("chat");
	return (
		<div role="alert">
			{t(syncFailed ? "inbox.shareSyncFailed" : "sky.shareUnavailable")}{" "}
			<Button variant="outline" size="xs" onClick={retry}>
				{t(syncFailed ? "inbox.retryShare" : "sky.retryScreen")}
			</Button>
		</div>
	);
}

function useOpenPanel(host: ReturnType<typeof skydiveHost>, open?: boolean, onOpened?: () => void) {
	const [expanded, show] = useState(false);
	useEffect(() => {
		if (!host || !open) return;
		show(true);
		onOpened?.();
	}, [host, open, onOpened]);
	return [expanded, show] as const;
}

function usePanel(props: Props) {
	const { client, session, local, onCollaboration, openOnMount, onOpened } = props;
	const host = useMemo(skydiveHost, []);
	const [expanded, show] = useOpenPanel(host, openOnMount, onOpened);
	const [state, update] = useState(initial);
	const [active, setActive] = useState(false);
	const [voiceReady, setVoiceReady] = useState(false);
	const { shareFailed, shareReady, retryShare } = useSkydiveSteer(
		client,
		session,
		!!state.source,
		voiceReady,
		onCollaboration,
	);
	const [screenError, setScreenError] = useState(false);
	const resetting = useRef(false);
	const [error, fail] = useState(false);
	const [reconnectVoice, setReconnectVoice] = useState(false);
	const [visionIssue, setVisionIssue] = useState(false);
	const [notice, setNotice] = useState("");
	const [invitation, invite] = useState<string>();
	const committing = useRef(false);
	const [submitting, setSubmitting] = useState(false);
	const [draft, setDraft] = useState<{ owner: string; text: string }>();
	const owner = JSON.stringify([state.id, state.source, taskAction(state.phase).op]);
	const goal = draft?.owner === owner ? draft.text : "";
	const setGoal = (text: string) => setDraft(text ? { owner, text } : undefined);

	const current = useRef({ props, state });
	const context = useMemo(() => createVoiceContext(() => current.current), []);
	useLayoutEffect(() => {
		current.current.props = props;
		context.capture();
	}, [props, context]);
	const localState = useSyncExternalStore(local.controller.subscribe, local.controller.getSnapshot);
	const request = useCallback((cmd: SkyCommand) => host!.request(session, cmd), [host, session]);
	const delegation = useMemo(() => createDelegation(local), [local]);
	const vision = useMemo(() => createVisionRequests(client, session, request), [client, session, request]);
	const media = useMemo(
		() =>
			createSkydiveMedia({
				client,
				session,
				request,
				watchContext: context.watch,
				invoke: (event) =>
					context.matches(event.name, event.context_id)
						? voiceTool(event, current.current.props, current.current.state, request)
						: Promise.resolve("任务或接管状态已变，原指令已取消，请等待用户重新指示，不要重试"),
				onText: setNotice,
				onReady: () => setVoiceReady(true),
				onFailure: (reason) => {
					if (reason === "reconnect") setReconnectVoice(true);
					else fail(true);
					setVoiceReady(false);
					setActive(false);
				},
				onScreenError: () => setScreenError(true),
				onScreenReady: () => setScreenError(false),
			}),
		[client, session, request, context],
	);
	const source = shareReady ? state.source : "";
	useEffect(() => {
		setScreenError(false);
		media.share(!!source);
		return () => media.share(false);
	}, [media, source]);
	const clear = useCallback(() => {
		vision.clear();
		media.stop();
		delegation.disconnect();
		setVoiceReady(false);
		setActive(false);
		setScreenError(false);
		setReconnectVoice(false);
		fail(false);
		setVisionIssue(false);
		invite(undefined);
		setNotice("");
		setDraft(undefined);
		const idle = { ...initial, takeoverShortcut: current.current.state.takeoverShortcut };
		current.current.state = idle;
		update(idle);
		show(false);
	}, [vision, media, delegation, show]);
	const end = useCallback(() => {
		if (resetting.current) return;
		resetting.current = true;
		clear();
		void request({ op: "reset" })
			.catch(() => fail(true))
			.finally(() => {
				resetting.current = false;
			});
	}, [clear, request]);
	useEffect(() => {
		if (!host) return;
		let closed = false;
		function sync(next?: SkyState) {
			if (!next) return;
			const previous = current.current.state;
			if (previous.source !== next.source) media.share(false);
			if (next.id && next.id !== previous.id) show(true);
			setVisionIssue(false);
			current.current.state = next;
			context.capture();
			update(next);
		}
		async function infer(event: SkyEvent) {
			const task = current.current.state;
			try {
				await vision.infer(event);
			} catch {
				// 后台核验失败时主循环仍可继续。状态一旦推进，旧请求不再影响面板。
				if (!closed && current.current.state === task) setVisionIssue(true);
			}
		}
		const unsubscribe = host.subscribe((event) => {
			// mic(false) 的旧画面状态可能晚于本地结束操作。此时不能重新登记共享。
			if (closed || event.session !== session || resetting.current) return;
			sync(event.state);
			switch (event.kind) {
				case "open":
					show(true);
					break;
				case "end":
					end();
					break;
				case "resume":
					void request({ op: "resume", id: event.id, control: event.control }).catch(() => fail(true));
					break;
				case "invite":
					invite(event.text ?? "");
					show(true);
					break;
				case "infer":
					void infer(event);
					break;
				case "infer_cancel":
					if (event.id) vision.cancel(event.id);
					break;
			}
		});
		async function select() {
			const previous = current.current.state;
			try {
				const snapshot = (await request({ op: "select" })) as SkyState | undefined;
				// 仅取主进程注册结果，不用迟到的连接回执覆盖任务进度或重新开启共享。
				if (!closed && previous === current.current.state) {
					sync({ ...previous, takeoverShortcut: snapshot?.takeoverShortcut });
				}
			} catch {
				if (!closed) fail(true);
			}
		}
		void select();
		const online = () => {
			if (!closed) return;
			closed = false;
			void select();
		};
		const offline = () => {
			if (closed) return;
			closed = true;
			clear();
			void host.request(session, { op: "close" }).catch(() => {});
		};
		window.addEventListener("offline", offline);
		window.addEventListener("online", online);
		return () => {
			window.removeEventListener("offline", offline);
			window.removeEventListener("online", online);
			unsubscribe();
			offline();
		};
	}, [host, session, request, end, clear, media, vision, show, context]);
	function start() {
		fail(false);
		setReconnectVoice(false);
		invite(undefined);
		try {
			setActive(true);
			media.startVoice();
		} catch {
			fail(true);
		}
	}
	function stopVoice() {
		media.stopVoice();
		setVoiceReady(false);
		setActive(false);
	}
	async function sendCommand(op: string) {
		if (op === "connect") {
			await delegation.toggle();
			return;
		}
		return (await request({
			op,
			id: state.id,
			control: state.control,
			text: goal,
			value: !state.automatic,
		})) as SkyState;
	}
	function beginGoal() {
		if (committing.current || !goal.trim() || goal.length > 3000) return false;
		committing.current = true;
		setSubmitting(true);
		return true;
	}
	async function command(op: string) {
		const submitsGoal = op === "task" || op === "steer";
		if (submitsGoal && !beginGoal()) return;
		fail(false);
		try {
			const value = await sendCommand(op);
			if (submitsGoal && value?.phase !== "declined") setDraft((latest) => (latest === draft ? undefined : latest));
		} catch {
			if (current.current.state.id === state.id) fail(true);
		} finally {
			if (submitsGoal) {
				committing.current = false;
				setSubmitting(false);
			}
		}
	}
	return {
		host,
		state,
		localState,
		expanded,
		show,
		active,
		end,
		start,
		stopVoice,
		command,
		error,
		reconnectVoice,
		visionIssue,
		notice,
		goal,
		submitting,
		setGoal,
		restore: draft && !goal ? () => setGoal(draft.text) : undefined,
		invitation,
		invite,
		shareFailed,
		screenError,
		retry: shareFailed
			? retryShare
			: () => {
					if (!source) return;
					setScreenError(false);
					media.share(true);
				},
	};
}

function SkyToggle({ active, expanded, toggle }: { active: boolean; expanded: boolean; toggle: () => void }) {
	const { t } = useTranslation("chat");
	return (
		<Button size="sm" variant={active ? "secondary" : "ghost"} aria-expanded={expanded} onClick={toggle}>
			<AudioLines aria-hidden="true" className={active ? "text-[var(--kit-success)]" : undefined} />
			Skydive · {active ? t("sky.listening") : t("sky.title")}
			<ChevronDown aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
		</Button>
	);
}

export function SkydivePanel(props: Props) {
	const {
		host,
		state,
		localState,
		expanded,
		show,
		active,
		end,
		start,
		stopVoice,
		command,
		error,
		reconnectVoice,
		visionIssue,
		notice,
		goal,
		submitting,
		setGoal,
		restore,
		invitation,
		invite,
		shareFailed,
		screenError,
		retry,
	} = usePanel(props);
	const { t } = useTranslation("chat");
	if (!host) return null;
	const paused = state.phase === "paused";
	const busy = working(state.phase);

	const linked = isSkydiveWorkspace(localState);
	const prompt = t(taskPrompt(state.phase));
	const action = taskAction(state.phase);
	const tooLong = goal.length > 3000;
	const disabled = submitting || !goal.trim() || tooLong;
	function submitKey(event: React.KeyboardEvent<HTMLInputElement>) {
		if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
		event.preventDefault();
		event.stopPropagation();
		if (disabled || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		void command(action.op);
	}
	return (
		<section className="mb-1 w-full min-w-0 space-y-1 text-[length:var(--kit-text-label)]" aria-label="Skydive">
			<div className="flex flex-wrap items-center gap-1.5">
				<SkyToggle active={active} expanded={expanded} toggle={() => show(!expanded)} />
				<SkyStatus
					state={state}
					paused={paused}
					busy={busy}
					command={command}
					end={end}
					visible={!!(expanded || active || state.source || linked)}
				/>
			</div>
			{reconnectVoice && <p role="alert">{t("sky.reconnectVoice")}</p>}
			{(shareFailed || screenError) && <ShareAlert syncFailed={shareFailed} retry={retry} />}
			{expanded && (
				<Card className="grid max-h-64 auto-rows-max grid-cols-1 gap-2 overflow-y-auto overscroll-contain p-3 [overflow-wrap:anywhere] motion-safe:animate-[var(--kit-animate-expand)]">
					<SkyToolbar
						agent={props.agent}
						state={state}
						linked={linked}
						locked={localState.busy || (!linked && localState.connected)}
						active={active}
						start={start}
						stopVoice={stopVoice}
						command={command}
					/>
					<p className="flex items-start gap-1.5 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
						<Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
						{t(privacyHint(state.takeoverShortcut))}
					</p>
					{invitation !== undefined && (
						<div className="flex flex-wrap items-center gap-1 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-2">
							<span className="min-w-0 flex-1 basis-32">{invitation || t("sky.voice")}</span>
							<Button size="xs" onClick={start} disabled={active}>
								{t("sky.accept")}
							</Button>
							<Button size="xs" variant="ghost" onClick={() => invite(undefined)}>
								{t("sky.decline")}
							</Button>
						</div>
					)}
					{restore && (
						<Button variant="outline" size="xs" onClick={restore}>
							{t("sky.restoreDraft")}
						</Button>
					)}
					<div className="flex flex-wrap items-center gap-2">
						<Input
							className="flex-1 basis-40"
							aria-label={prompt}
							placeholder={prompt}
							value={goal}
							aria-invalid={tooLong}
							onKeyDown={submitKey}
							onChange={(e) => setGoal(e.target.value)}
						/>
						<Button key={controlKey(state, action.label)} disabled={disabled} onClick={() => void command(action.op)}>
							{t(action.label)}
						</Button>
						{action.op === "steer" && (
							<Button key={controlKey(state, "cancel")} variant="outline" onClick={() => void command("cancel")}>
								{t("sky.cancel")}
							</Button>
						)}
					</div>
					{tooLong && <p role="alert">{t("sky.tooLong")}</p>}
					<SkyFeedback state={state} notice={notice} error={error} visionIssue={visionIssue} />
				</Card>
			)}
		</section>
	);
}
