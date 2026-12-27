import { randomUUID } from "node:crypto";
import { type BrowserWindow, dialog, globalShortcut } from "electron";
import {
	ComputerConversation,
	createComputerModel,
	SkydiveAgent,
	type State,
} from "../../vendor/skydive/src/index.mjs";
import { SkyControls } from "./skydive-controls.ts";
import { FrameUnavailable, type MacScreen, selectScreen, supported } from "./skydive-screen.ts";

type Task = {
	id: string;
	objective: string;
	phase: string;
	summary: string;
	attempt: number;
	memory?: ComputerConversation;
	agent?: SkydiveAgent;
};
type Command = { op: string; id?: string; control?: number; text?: string; value?: unknown };
const idle = { phase: "idle", summary: "" };
const terminal = new Set(["completed", "failed", "cancelled", "blocked"]);
const waiting = (phase: string) => phase === "paused" || phase === "needs_input";
const resultLimit = 16;
const resultLifetime = 10 * 60_000;
const summary = (text: unknown) => (typeof text === "string" ? text.trim().slice(0, 3000) : "");

// 指令末尾可能是用户的操作限制，超长时必须整条拒绝。
function instruction(text: unknown) {
	if (typeof text !== "string" || !text.trim() || text.length > 3000) throw Error("桌面指令须为 1 至 3000 个字符");
	return text.trim();
}

function phaseOf(s: State) {
	if (s.phase === "reported") return s.reason === "completed" ? "completed" : "blocked";
	if (s.phase === "idle") return "blocked";
	if (s.phase === "paused") return s.reason === "needs_input" ? "needs_input" : "blocked";
	return s.phase;
}
export class Skydive {
	private screen?: MacScreen;
	private current?: Task;
	private remoteTask?: string;
	private remoteEpoch = 0;
	private results = new Map<string, { phase: string; summary: string; timer: NodeJS.Timeout }>();
	private session = "";
	private automatic = false;
	private generation = 0;
	private control = 0;
	private approvalEpoch = 0;
	private targetCheck?: NodeJS.Timeout;
	private choosing = false;
	private pending = new Map<string, (choice?: unknown) => void>();
	private lastCapture = 0;
	private microphone = false;
	private readonly bar = new SkyControls((action, { id, control }) => {
		if (id !== this.current?.id || control !== this.control) return;
		if (action === "pause") this.pause();
		if (action === "resume" && this.current?.phase === "paused") this.emit({ kind: "resume", id, control });
		if (action === "open") this.focus();
		if (action === "end") {
			this.emit({ kind: "end" });
			++this.generation;
			this.microphone = false;
			this.unshare();
			this.notify();
		}
	});
	constructor(private readonly window: () => BrowserWindow) {}
	get micAllowed() {
		return this.microphone;
	}
	get active() {
		return !!this.screen;
	}
	private emit(message: object) {
		const win = this.window();
		if (!win?.isDestroyed() && !win?.webContents.isDestroyed())
			win.webContents.send("kit:sky-event", { session: this.session, ...message });
	}
	private state() {
		const task = this.current;
		return {
			...(task ? { id: task.id, phase: task.phase, summary: task.summary } : idle),
			source: this.screen?.name ?? "",
			control: this.control,
			automatic: this.automatic,
		};
	}
	private notify() {
		const state = this.state();
		if (this.screen || this.microphone) this.bar.show(state, this.microphone, !!this.screen);
		else this.bar.close();
		this.emit({ kind: "state", state });
	}
	focus() {
		const win = this.window();
		win.show();
		win.focus();
		this.emit({ kind: "open", state: this.state() });
	}
	install() {
		if (!supported) return;
		globalShortcut.register("CommandOrControl+Shift+Space", () => this.focus());
		globalShortcut.register("CommandOrControl+Shift+Escape", () => this.pause());
	}
	close() {
		++this.generation;
		this.microphone = false;
		this.unshare();
		for (const done of this.pending.values()) done();
		this.session = "";
		this.bar.close();
	}
	stopRemote(reason: "disconnect" | "cancel" = "disconnect") {
		this.remoteEpoch++;
		if (this.remoteTask && this.current?.id === this.remoteTask) this.cancel();
		// 停止单个云端回合不解除工具绑定，不清空无关的已完成任务。
		if (reason === "disconnect") this.clearRemote();
	}
	private clearRemote() {
		this.remoteTask = undefined;
		for (const { timer } of this.results.values()) clearTimeout(timer);
		this.results.clear();
	}
	// 只留本次绑定与共享目标下的委派摘要，不保存任务对象、画面或推理历史。
	private finishRemote({ id, phase, summary }: Task) {
		this.remoteTask = undefined;
		if (this.results.size >= resultLimit) {
			const oldest = this.results.keys().next().value!;
			clearTimeout(this.results.get(oldest)!.timer);
			this.results.delete(oldest);
		}
		const timer = setTimeout(() => this.results.delete(id), resultLifetime);
		timer.unref();
		this.results.set(id, { phase, summary, timer });
	}
	private remoteResult(id: string) {
		const task = id && this.remoteTask === id && this.current?.id === id ? this.current : this.results.get(id);
		if (!task) throw Error("找不到该任务");
		return { task_id: id, status: task.phase, summary: task.summary };
	}
	private cancel() {
		const task = this.current;
		if (!task || terminal.has(task.phase)) return;
		task.phase = "cancelled";
		task.summary = "";
		this.stopAgent(task);
		this.notify();
	}
	private stopAgent(task: Task) {
		this.control++;
		const agent = task.agent;
		task.agent = undefined;
		this.screen?.stop();
		void agent?.close();
		if (terminal.has(task.phase)) {
			task.memory = undefined;
			task.objective = "";
			if (this.remoteTask === task.id) this.finishRemote(task);
		}
	}
	private pause() {
		const task = this.current;
		if (!task?.agent || terminal.has(task.phase) || waiting(task.phase)) return;
		task.phase = "paused";
		this.stopAgent(task);
		this.notify();
	}
	private unshare() {
		this.control++;
		clearInterval(this.targetCheck);
		++this.approvalEpoch;
		this.automatic = false;
		if (this.current?.agent) this.stopAgent(this.current);
		this.screen?.dispose();
		this.screen = undefined;
		this.current = undefined;
		this.clearRemote();
		this.lastCapture = 0;
	}
	private checkTarget(target: MacScreen) {
		if (target !== this.screen) return false;
		if (target.exists()) return true;
		this.unshare();
		this.notify();
		return false;
	}
	private async share(binding?: number) {
		if (this.choosing) throw Error("已有授权请求");
		this.choosing = true;
		try {
			this.unshare();
			const epoch = this.control;
			this.notify();
			const source = await selectScreen();
			if (!source) return false;
			if (epoch !== this.control || (binding !== undefined && binding !== this.remoteEpoch) || !source.exists()) {
				source.dispose();
				return false;
			}
			this.control++;
			this.screen = source;
			// 即使界面收起、用户暂停或未开麦也要发现关窗。这里只查目标是否存在，不采集画面。
			this.targetCheck = setInterval(() => this.checkTarget(source), 1000);
			this.notify();
			return true;
		} finally {
			this.choosing = false;
		}
	}
	private async approve(title: string, text: string) {
		const epoch = this.generation;
		const { response } = await dialog.showMessageBox(this.window(), {
			type: "question",
			buttons: ["取消", "允许"],
			cancelId: 0,
			defaultId: 0,
			message: title,
			detail: text,
		});
		return response === 1 && epoch === this.generation;
	}
	private infer(payload: unknown, signal: AbortSignal) {
		return new Promise((resolve, reject) => {
			const id = randomUUID();
			const done = (choice?: unknown) => {
				clearTimeout(timer);
				this.pending.delete(id);
				signal.removeEventListener("abort", cancel);
				if (choice) resolve(choice);
				else reject(Error("视觉推理取消或失败"));
			};
			const cancel = () => {
				if (this.pending.has(id)) this.emit({ kind: "infer_cancel", id });
				done();
			};
			const timer = setTimeout(cancel, 45000);
			if (signal.aborted) return cancel();
			signal.addEventListener("abort", cancel, { once: true });
			this.pending.set(id, done);
			this.emit({ kind: "infer", id, payload });
		});
	}
	private run(task: Task) {
		const target = this.screen;
		if (!target || this.current !== task || task.agent || !this.checkTarget(target)) throw Error("请核对共享范围");
		task.attempt++;
		this.control++;
		task.memory ??= new ComputerConversation({ fastFrames: 2, slowFrames: 2 });
		const alive = () => this.current === task && task.agent === agent && this.screen === target;
		const publish = (s: State) => {
			if (!alive()) return;
			task.phase = phaseOf(s);
			task.summary = summary(s.text || s.summary) || task.summary;
			// 等执行器记下退出原因、释放监听后，才让用户回答或开启下一项任务。
			if (!terminal.has(task.phase) && !waiting(task.phase)) this.notify();
		};
		const agent: SkydiveAgent = new SkydiveAgent({
			active: alive,
			publish,
			onError: () => publish({ phase: "failed" }),
			conversation: task.memory,
			infer: createComputerModel({ transport: (payload, signal) => this.infer(payload, signal) }),
			host: {
				call: async (a) => {
					if (!alive()) throw Error("任务已结束");
					if (a.op === "start" || a.op === "stop" || a.op === "clear_annotations") return;
					if (a.op === "frame") return target.observe();
					if (a.op === "release_inputs") return target.stop();
					return target.execute(a);
				},
			},
		});
		task.agent = agent;
		task.phase = "running";
		task.summary = "";
		this.notify();
		try {
			target.arm(() => this.pause());
		} catch (error) {
			task.phase = "failed";
			task.summary = "请检查辅助功能与输入监听权限";
			this.stopAgent(task);
			this.notify();
			throw error;
		}
		const timer = setTimeout(() => {
			if (alive()) this.pause();
		}, 180000);
		void Promise.resolve(agent.submit(task.objective, { turnId: randomUUID() })).finally(() => {
			clearTimeout(timer);
			if (!alive()) return;
			if (!terminal.has(task.phase) && !waiting(task.phase)) task.phase = "failed";
			this.stopAgent(task);
			this.notify();
		});
	}
	private async start(objective: string, remote = false) {
		if (this.current && !terminal.has(this.current.phase)) throw Error("请先完成当前任务");
		const binding = remote ? this.remoteEpoch : undefined;
		if (!this.screen && !(await this.share(binding))) return { phase: "declined" };
		const selected = this.screen;
		const control = this.control;
		if (!selected || (remote && binding !== this.remoteEpoch)) throw Error("授权已变化");
		// 远程工具绑定只允许提交目标，所有入口的桌面授权均由本进程按当前共享目标核验。
		if (!this.automatic && !(await this.approve("允许此任务操作所选画面？", `${selected.name}\n${objective}`)))
			return { phase: "declined" };
		// 等待确认期间即使另一任务已完成，旧的启动请求也不能重新执行。
		if (control !== this.control || !this.checkTarget(selected) || (remote && binding !== this.remoteEpoch))
			throw Error("授权已变化");
		const task = {
			id: randomUUID(),
			objective,
			phase: "starting",
			summary: "",
			attempt: 0,
		};
		this.current = task;
		this.remoteTask = remote ? task.id : undefined;
		this.run(task);
		return this.state();
	}
	private async waitForTask(generation: number, id: string) {
		const deadline = Date.now() + 16000;
		while (
			generation === this.generation &&
			this.current?.id === id &&
			!terminal.has(this.current.phase) &&
			!waiting(this.current.phase) &&
			Date.now() < deadline
		)
			await new Promise((r) => setTimeout(r, 200));
		if (generation !== this.generation) throw Error("会话已切换");
		return this.remoteResult(id);
	}
	private invite(text: string) {
		if (this.microphone) return { phase: "active" };
		this.focus();
		this.emit({ kind: "invite", text });
		return { phase: "invited" };
	}
	private async submitRemote(text: string, generation: number) {
		const state = await this.start(instruction(text), true);
		if (state.phase === "declined") return state;
		// 等待短任务，长任务回填状态，保留按原 ID 查询的入口。
		if (!("id" in state) || typeof state.id !== "string") throw Error("任务未启动");
		return this.waitForTask(generation, state.id);
	}
	async remote(session: string, kind: string, text: string) {
		if (!session || this.session !== session) throw Error("当前会话不匹配");
		if (kind === "invite") return this.invite(text);
		if (kind === "task") return this.submitRemote(text, this.generation);
		if (kind === "cancel") {
			if (!text || this.current?.id !== text || text !== this.remoteTask) throw Error("找不到可取消的任务");
			this.cancel();
		} else if (kind !== "status") throw Error("无效请求");
		return this.remoteResult(text);
	}
	async request(id: string, cmd: Command) {
		if (!supported || !id || typeof id !== "string" || id.length > 256) throw Error("当前会话不可用");
		if (cmd.op === "reset" && id === this.session) {
			this.close();
			this.session = id;
			// 关闭麦克风和取消任务也会发送状态，最后以清空共享后的快照为准。
			this.notify();
			return this.state();
		}
		if (cmd.op === "select") {
			if (this.session !== id) {
				this.close();
				this.session = id;
			}
			return this.state();
		}
		if (id !== this.session) throw Error("请重新连接会话");
		if (cmd.control !== undefined && cmd.control !== this.control) throw Error("桌面任务或接管状态已变化");
		return this.executeControl(id, cmd);
	}
	private async adjust(id: string | undefined, text: string) {
		const task = this.current;
		const target = this.screen;
		if (!text || !task || task.id !== id || terminal.has(task.phase)) throw Error("当前没有可调整的桌面任务");
		if (!target || !this.checkTarget(target)) throw Error("请核对共享范围");
		if (!waiting(task.phase) && this.automatic && task.agent?.steer(text, { turnId: randomUUID() })) {
			task.objective = text;
			this.control++;
			return;
		}
		this.pause();
		const { phase, attempt } = task;
		const answering = phase === "needs_input";
		const approved = await this.approve(
			answering ? "回答并继续桌面任务？" : "调整并继续桌面任务？",
			[target.name, answering && task.summary, text].filter(Boolean).join("\n"),
		);
		if (!approved || task !== this.current || task.attempt !== attempt || task.phase !== phase || !waiting(phase))
			throw Error("调整未生效");
		task.objective = text;
		this.run(task);
	}
	private async sharedFrame(id: string) {
		const target = this.screen;
		if (!target || Date.now() - this.lastCapture < 950) return;
		this.lastCapture = Date.now();
		const current = () => id === this.session && this.checkTarget(target);
		try {
			const frame = await target.capture();
			if (current()) return frame.data;
		} catch (error) {
			// 用户结束或切换共享时，已释放窗口的在途取帧属于正常取消。
			if (current() && !(error instanceof FrameUnavailable)) throw error;
		}
	}
	private async setAutomatic(enabled: boolean) {
		const epoch = ++this.approvalEpoch;
		const target = this.screen;
		if (!enabled || !target) {
			this.automatic = false;
			return;
		}
		const approved = await this.approve(
			"允许本次协作自动操作电脑？",
			`${target.name}\n仅限当前共享目标。切换或关闭协作后失效。`,
		);
		if (epoch === this.approvalEpoch && this.checkTarget(target)) this.automatic = approved;
	}
	private async executeControl(id: string, cmd: Command) {
		switch (cmd.op) {
			case "close":
				this.close();
				return;
			case "share":
				await this.share();
				break;
			case "mic":
				this.microphone = cmd.value === true;
				break;
			case "unshare":
				this.unshare();
				break;
			case "frame":
				return this.sharedFrame(id);
			case "answer":
				this.pending.get(cmd.id ?? "")?.(cmd.value);
				return;
			case "automatic":
				await this.setAutomatic(cmd.value === true);
				this.control++;
				break;
			case "task":
				return this.start(instruction(cmd.text));
			case "steer":
				await this.adjust(cmd.id, instruction(cmd.text));
				break;
			case "resume":
				if (this.current?.phase === "paused" && cmd.id === this.current.id) this.run(this.current);
				break;
			case "pause":
				if (cmd.id && cmd.id !== this.current?.id) throw Error("任务已切换");
				this.pause();
				break;
			case "cancel":
				if (cmd.id !== this.current?.id) throw Error("任务已切换");
				this.cancel();
				break;
			default:
				throw Error("未知操作");
		}
		this.notify();
		return this.state();
	}
}
