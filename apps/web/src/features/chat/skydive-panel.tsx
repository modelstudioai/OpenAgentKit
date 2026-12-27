import type { UseChatResult } from "@openagentkit/sdk/chat/hooks";
import { inferWriteTarget, SkydiveInputSchema, type SkydiveResult } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import type { useSessionInbox } from "@openagentkit/sdk/sessions/hooks";
import { Badge, Button, Card, Input } from "@openagentpack/kit-chat-ui";
import {
	AudioLines,
	ChevronDown,
	Info,
	Link2,
	Mic,
	MicOff,
	Monitor,
	Pause,
	Play,
	ScreenShare,
	ScreenShareOff,
	ShieldCheck,
	ShieldQuestion,
	Unlink2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type SkyCommand, type SkyEvent, type SkyState, skydiveHost } from "../../lib/host";
import type { LocalWorkspace } from "../../lib/local-tools";
import { startVoice } from "../../lib/skydive-voice";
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
};
const initial: SkyState = { source: "", automatic: false, summary: "", phase: "idle" };
const isSky = (local: LocalWorkspace) => local.controller.getSnapshot().tools.some((t) => t.id === "skydive_task");

function phaseLabel(phase: string, error: boolean, busy: boolean, paused: boolean) {
	if (error) return "sky.error";
	if (phase === "idle") return;
	if (paused) return "sky.paused";
	if (busy) return "sky.running";
	return phase === "completed" ? "sky.done" : "sky.stopped";
}
type Request = (cmd: SkyCommand) => Promise<unknown>;
async function answerVision(
	event: SkyEvent,
	client: KitClient,
	session: string,
	signal: AbortSignal,
	request: Request,
) {
	try {
		const input = SkydiveInputSchema.parse({ ...event.payload, op: "infer" });
		const result = await client.skydive(session, input, signal);
		if (!signal.aborted) await request({ op: "answer", id: event.id, value: result.choice });
	} catch (error) {
		if (!signal.aborted) await request({ op: "answer", id: event.id }).catch(() => {});
		throw error;
	}
}
function syncPermission(local: LocalWorkspace, automatic: boolean) {
	if (isSky(local)) local.controller.setPermission(automatic ? "session" : "ask");
}
async function toggleTools(local: LocalWorkspace) {
	if (isSky(local)) {
		local.disconnect();
		return;
	}
	if (local.controller.getSnapshot().connected || !(await local.connect("", "", "skydive"))) throw Error();
	const ids = local.controller.getSnapshot().tools.map((tool) => tool.id);
	try {
		if (!ids.length || ids.some((id) => !id.startsWith("skydive_"))) throw Error();
		await local.controller.enable(ids, false);
	} catch (error) {
		local.disconnect();
		throw error;
	}
}
async function cloudTask(p: Props, name: string, text: string) {
	if (!text) return "任务为空";
	if (p.chat.phase === "running" && p.local.controller.getSnapshot().enabled && inferWriteTarget(text))
		return "请先在输入框确认写入范围，不能在运行中调整写入位置";
	if (p.chat.phase === "running")
		return (await p.queue.submit({ delivery: name === "steer" ? "steer" : "next_turn", text }))
			? "请求已投递，尚未确认执行"
			: "投递未确认";
	if (name === "steer" || !p.chat.canSend) return "当前没有可引导的任务，或正在等待审批";
	return (await p.delegate(text)) ? "已受理" : "未确认";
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
					<Button size="xs" variant="outline" onClick={() => void command(paused ? "resume" : "pause")}>
						{paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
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
			<Button size="sm" variant={active ? "secondary" : "ghost"} onClick={active ? stopVoice : start}>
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
	label,
	notice,
	summary,
}: {
	label: ReturnType<typeof phaseLabel>;
	notice: string;
	summary: string;
}) {
	const { t } = useTranslation("chat");
	return (
		<>
			{notice && <p className="text-[var(--kit-fg-muted)]">{notice}</p>}
			<div role="status" className="flex flex-wrap items-center gap-2 text-[var(--kit-fg-muted)] empty:hidden">
				{label === "sky.error" ? (
					<span className="text-[var(--kit-danger)]">{t(label)}</span>
				) : (
					<>
						{label && <Badge variant="secondary">{t(label)}</Badge>}
						{summary}
					</>
				)}
			</div>
		</>
	);
}

export function SkydivePanel(props: Props) {
	const { client, session, local, agent, onCollaboration } = props;
	const host = useMemo(skydiveHost, []);
	const [expanded, show] = useState(false);
	const [state, update] = useState(initial);
	const [active, setActive] = useState(false);
	const [voiceReady, setVoiceReady] = useState(false);
	const shareFailed = useSkydiveSteer(client, session, !!state.source, voiceReady, onCollaboration);
	const resetting = useRef(false);
	const [error, fail] = useState(false);
	const [notice, setNotice] = useState("");
	const [invitation, invite] = useState("");
	const [goal, setGoal] = useState("");
	const voice = useRef<ReturnType<typeof startVoice> | undefined>(undefined);
	const current = useRef({ props, state });
	current.current = { props, state };
	const localState = useSyncExternalStore(local.controller.subscribe, local.controller.getSnapshot);
	const { t } = useTranslation("chat");
	const request = useCallback((cmd: SkyCommand) => host!.request(session, cmd), [host, session]);
	const stopVoice = useCallback(() => {
		voice.current?.stop();
		voice.current = undefined;
		setVoiceReady(false);
		setActive(false);
	}, []);
	const end = useCallback(() => {
		if (resetting.current) return;
		resetting.current = true;
		stopVoice();
		if (isSky(local)) local.disconnect();
		void request({ op: "reset" })
			.catch(() => fail(true))
			.finally(() => {
				resetting.current = false;
			});
		invite("");
		setNotice("");
		update(initial);
		show(false);
	}, [local, request, stopVoice]);
	useEffect(() => {
		if (!host) return;
		const controller = new AbortController();
		function sync(next: SkyState) {
			if (current.current.state.source !== next.source) voice.current?.clearFrame();
			update(next);
			if (next.phase !== "idle") show(true);
		}
		const unsubscribe = host.subscribe((event) => {
			// mic(false) 的旧画面状态可能晚于本地结束操作。此时不能重新登记共享。
			if (event.session !== session || resetting.current) return;
			if (event.state) sync(event.state);
			switch (event.kind) {
				case "open":
					show(true);
					break;
				case "end":
					end();
					break;
				case "resume":
					void request({ op: "resume", id: current.current.state.id }).catch(() => fail(true));
					break;
				case "invite":
					invite(event.text || t("sky.voice"));
					show(true);
					break;
				case "infer":
					void answerVision(event, client, session, controller.signal, request).catch(() => {
						if (!controller.signal.aborted) fail(true);
					});
					break;
			}
		});
		void host.request(session, { op: "select" }).catch(() => fail(true));
		const offline = () => {
			controller.abort();
			stopVoice();
			update(initial);
			void host.request(session, { op: "close" }).catch(() => {});
		};
		window.addEventListener("offline", offline);
		return () => {
			window.removeEventListener("offline", offline);
			unsubscribe();
			offline();
		};
	}, [host, client, session, request, end, t, stopVoice]);
	if (!host) return null;
	function start() {
		fail(false);
		invite("");
		voice.current = startVoice({
			client,
			session,
			request,
			invoke: (event) => voiceTool(event, current.current.props, current.current.state, request),
			onText: setNotice,
			onReady: () => setVoiceReady(true),
			onFailure: () => {
				fail(true);
				setVoiceReady(false);
				setActive(false);
				voice.current = undefined;
			},
		});
		setActive(true);
	}
	async function command(op: string) {
		fail(false);
		try {
			if (op === "connect") {
				await toggleTools(local);
				return;
			}
			if (["share", "unshare"].includes(op)) {
				voice.current?.clearFrame();
				syncPermission(local, false);
			}
			const value = (await request({ op, id: state.id, text: goal, value: !state.automatic })) as SkyState;
			if (op === "task" && value.phase !== "declined") setGoal("");
			if (op === "automatic") syncPermission(local, value.automatic);
		} catch {
			fail(true);
		}
	}
	const paused = state.phase === "paused";
	const busy = ["running", "observing", "checking", "starting"].includes(state.phase);
	const linked = isSky(local);
	const label = phaseLabel(state.phase, error, busy, paused);
	return (
		<section className="mb-1 w-full min-w-0 space-y-1 text-[length:var(--kit-text-label)]" aria-label="Skydive">
			<div className="flex flex-wrap items-center gap-1.5">
				<Button
					size="sm"
					variant={active ? "secondary" : "ghost"}
					aria-expanded={expanded}
					onClick={() => show(!expanded)}
				>
					<AudioLines aria-hidden="true" className={active ? "text-[var(--kit-success)]" : undefined} />
					Skydive · {active ? t("sky.listening") : t("sky.title")}
					<ChevronDown aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
				</Button>
				<SkyStatus
					state={state}
					paused={paused}
					busy={busy}
					command={command}
					end={end}
					visible={!!(expanded || active || state.source || linked)}
				/>
			</div>
			{expanded && (
				<Card className="grid max-h-64 auto-rows-max grid-cols-1 gap-2 overflow-y-auto overscroll-contain p-3 [overflow-wrap:anywhere] motion-safe:animate-[var(--kit-animate-expand)]">
					<SkyToolbar
						agent={agent}
						state={state}
						linked={linked}
						locked={localState.busy || (!linked && localState.connected)}
						active={active}
						start={start}
						stopVoice={stopVoice}
						command={command}
					/>
					{shareFailed && <p role="alert">{t("inbox.shareSyncFailed")}</p>}
					<p className="flex items-start gap-1.5 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
						<Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
						{t("sky.privacy")}
					</p>
					{invitation && (
						<div className="flex flex-wrap items-center gap-1 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-2">
							<span className="min-w-0 flex-1 basis-32">{invitation}</span>
							<Button size="xs" onClick={start} disabled={active}>
								{t("sky.accept")}
							</Button>
							<Button size="xs" variant="ghost" onClick={() => invite("")}>
								{t("sky.decline")}
							</Button>
						</div>
					)}
					<div className="flex flex-wrap items-center gap-2">
						<Input
							className="flex-1 basis-40"
							aria-label={t("sky.goal")}
							placeholder={t("sky.goal")}
							value={goal}
							onChange={(e) => setGoal(e.target.value)}
						/>
						<Button disabled={!goal.trim() || paused} onClick={() => void command(busy ? "steer" : "task")}>
							{t(busy ? "sky.adjust" : "sky.run")}
						</Button>
						{(busy || paused) && (
							<Button variant="outline" onClick={() => void command("cancel")}>
								{t("sky.cancel")}
							</Button>
						)}
					</div>
					<SkyFeedback label={label} notice={notice} summary={state.summary} />
				</Card>
			)}
		</section>
	);
}
