// @vitest-environment jsdom

import { KitError, type SkydiveInput, type SkydiveResult } from "@openagentkit/sdk/protocol";
import { createKitClient, type KitClient } from "@openagentkit/sdk/providers/kit";
import i18n from "i18next";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import { expect, it, vi } from "vitest";
import en from "../../i18n/locales/en/chat.ts";
import zh from "../../i18n/locales/zh-CN/chat.ts";
import type { SkyCommand, SkyEvent } from "../../lib/host";
import { LocalToolsButton } from "./local-tools";
import { SkydivePanel } from "./skydive-panel";
import { useSkydiveSteer } from "./use-screen-steer";
import { useSteer } from "./use-steer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function desktopPanel(
	voice?: (context?: number) => Promise<SkydiveResult>,
	selection?: Promise<{ takeoverShortcut: boolean }>,
) {
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh }, en: { chat: en } } });
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const previous = window.kitDesktop;
	let receive!: (event: SkyEvent) => void;
	const request = vi.fn(async (_: string, cmd: SkyCommand) => {
		if (cmd.op === "select") return selection;
		return cmd.op === "frame" ? "QUJD" : { id: cmd.id, phase: "running" };
	});
	const screen = vi.fn(async (_image: string): Promise<SkydiveResult> => ({}));
	window.kitDesktop = {
		role: "main",
		skydive: request,
		onSkydive: (fn: typeof receive) => {
			receive = fn;
			return () => {};
		},
	} as unknown as Window["kitDesktop"];
	const snapshot = { tools: [] };
	const cloud = {
		phase: "running",
		providerTurn: { status: "active", startEventId: "A", previousEndEventId: "previous", inputEventId: "input-A" },
	};
	const submit = vi.fn(async () => true);
	const replies = new Map<string, string>();
	const queue = { submit, steerReady: true };
	const props = {
		session: "s",
		chat: cloud,
		queue,
		client: {
			skydive: async (_: string, input: SkydiveInput) => {
				if (input.op === "infer") throw Error("核验失败");
				if (input.op === "exchange") for (const result of input.results ?? []) replies.set(result.id, result.text);
				if (input.op === "exchange" && input.audio && voice) return voice(input.context_id);
				if (input.op === "exchange" && !input.audio && input.image) return screen(input.image);
				return { channel: "share" };
			},
		},
		agent: "协作助手",
		local: { controller: { getSnapshot: () => snapshot, subscribe: () => () => {} } },
		onCollaboration: vi.fn(),
	} as unknown as ComponentProps<typeof SkydivePanel>;
	await act(async () => root.render(<SkydivePanel {...props} />));
	const send = (event: Omit<SkyEvent, "session">) => act(async () => receive({ ...event, session: "s" }));
	const state = (phase: string, summary = "", id = "a") =>
		send({ kind: "state", state: { id, phase, summary, source: "共享窗口", automatic: false } });
	const button = (label: string) => Array.from(node.querySelectorAll("button")).find((b) => b.textContent === label);
	const input = () => node.querySelector("input")!;
	const type = (text: string) =>
		act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
			input().dispatchEvent(new Event("input", { bubbles: true }));
		});
	const close = async () => {
		await act(async () => root.unmount());
		window.kitDesktop = previous;
		node.remove();
	};
	return { node, state, send, button, input, type, request, screen, close, cloud, submit, queue, replies };
}

function stubAudio() {
	let capture!: () => () => void;
	vi.stubGlobal("navigator", {
		mediaDevices: { getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) },
	});
	vi.stubGlobal(
		"AudioContext",
		class {
			async resume() {}
			async close() {}
			audioWorklet = { addModule: async () => {} };
			createMediaStreamSource() {
				return { connect: vi.fn() };
			}
		},
	);
	vi.stubGlobal(
		"AudioWorkletNode",
		class {
			port = { onmessage: vi.fn(), close: vi.fn(), postMessage: (id: number) => (this.context = id) };
			context?: number;
			constructor() {
				capture = () => {
					const data = { pcm: new Int16Array(1600), context: this.context };
					return () => this.port.onmessage({ data });
				};
			}
			connect() {}
			disconnect() {}
		},
	);
	return () => capture();
}

it("语音连续无法对齐时明确提示重开，重开前不发控制，重开后只执行新指令", async () => {
	const capture = stubAudio();
	const voice = vi
		.fn(
			async (context_id?: number): Promise<SkydiveResult> => ({
				events: [{ type: "tool", id: "fresh", context_id, value: "继续", name: "resume" }],
			}),
		)
		.mockRejectedValueOnce(
			new KitError("conflict", "重新开启语音", { details: { reason: "voice_reconnect_required" } }),
		);
	const p = await desktopPanel(voice);
	try {
		await p.state("paused");
		await act(async () => p.button(zh.sky.voice)!.click());
		const late = capture();
		await act(async () => capture()());
		expect(p.node.textContent).toContain(zh.sky.reconnectVoice);
		expect(p.button(zh.sky.unshare)).toBeDefined();
		expect(p.request.mock.calls.some(([, cmd]) => cmd.op === "resume")).toBe(false);
		await act(async () => p.button(zh.sky.voice)!.click());
		await act(async () => late());
		expect(voice).toHaveBeenCalledOnce();
		await act(async () => capture()());
		expect(voice).toHaveBeenCalledTimes(2);
		expect(p.node.textContent).not.toContain(zh.sky.reconnectVoice);
		expect(p.request.mock.calls.filter(([, cmd]) => cmd.op === "resume")).toHaveLength(1);
	} finally {
		await p.close();
		vi.unstubAllGlobals();
	}
});

it.each([
	[4, false],
	[22, false],
	[22, true],
] as const)("积压 %i 块音频时保留独立看屏，折叠面板仍提示重开语音（首帧失败 %s）", async (count, failed) => {
	vi.useFakeTimers();
	const capture = stubAudio();
	let reject!: (error: Error) => void;
	const voice = vi.fn(
		() =>
			new Promise<SkydiveResult>((_, fail) => {
				reject = fail;
			}),
	);
	const p = await desktopPanel(voice);
	const toggle = () => p.node.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
	try {
		if (failed) p.screen.mockRejectedValueOnce(Error("首次看屏失败"));
		await p.state("running");
		expect(p.screen).toHaveBeenCalledExactlyOnceWith("QUJD");
		expect(p.node.textContent?.includes(zh.sky.shareUnavailable)).toBe(failed);
		await act(async () => p.button(zh.sky.voice)!.click());
		await act(async () => toggle().click());
		for (let i = 0; i < count; i++) await act(async () => capture()());
		// 首包在途，20 块待发。再来一块须立即停麦并恢复独立发帧，无须等待 409。
		expect(p.screen).toHaveBeenCalledTimes(count === 22 ? 2 : 1);
		expect(p.node.textContent?.includes(zh.sky.reconnectVoice)).toBe(count === 22);
		await act(async () =>
			reject(new KitError("conflict", "重新开启语音", { details: { reason: "voice_reconnect_required" } })),
		);
		await act(async () => vi.advanceTimersByTimeAsync(1100));
		expect(voice).toHaveBeenCalledOnce();
		expect(p.screen).toHaveBeenCalledTimes(3);
		expect(p.node.textContent).not.toContain(zh.sky.shareUnavailable);
		expect(toggle().getAttribute("aria-expanded")).toBe("false");
		expect(p.node.querySelector('[role="alert"]')?.textContent).toContain(zh.sky.reconnectVoice);
		await act(async () => p.button(zh.sky.pause)!.click());
		expect(p.node.textContent).toContain(zh.sky.reconnectVoice);
		await act(async () => p.button(zh.sky.end)!.click());
		expect(p.node.textContent).not.toContain(zh.sky.reconnectVoice);
		await act(async () => vi.advanceTimersByTimeAsync(1100));
		expect(p.screen).toHaveBeenCalledTimes(3);
	} finally {
		await p.close();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	}
});

it("语音中断后独立看屏恢复失败，折叠时也能发现并重试，迟到语音不再执行", async () => {
	const capture = stubAudio();
	let reply!: () => void;
	const p = await desktopPanel(
		(context_id) =>
			new Promise((resolve) => {
				reply = () => resolve({ events: [{ type: "tool", id: "old", context_id, value: "继续", name: "resume" }] });
			}),
	);
	try {
		await p.state("paused");
		await act(async () => p.button(zh.sky.voice)!.click());
		await act(async () => p.node.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
		p.screen.mockRejectedValueOnce(Error("看屏失败"));
		for (let i = 0; i < 22; i++) await act(async () => capture()());
		expect(p.node.textContent).toContain(zh.sky.shareUnavailable);
		await act(async () => p.button(zh.sky.retryScreen)!.click());
		expect(p.screen).toHaveBeenCalledTimes(3);
		expect(p.node.textContent).not.toContain(zh.sky.shareUnavailable);
		expect(p.node.textContent).toContain(zh.sky.reconnectVoice);
		await act(async () => reply());
		expect(p.request.mock.calls.some(([, cmd]) => cmd.op === "resume")).toBe(false);
	} finally {
		await p.close();
		vi.unstubAllGlobals();
	}
});

it("转写误含工具标记时不显示原文或执行命令，下一句正常读屏可展示", async () => {
	const capture = stubAudio();
	let text = "<function=desktop> <parameter=text> KIT CHECK 12345 </parameter> </function> </tool_call>";
	const p = await desktopPanel(async () => ({ events: [{ type: "text", value: text }] }));
	try {
		await p.state("paused");
		await act(async () => p.button(zh.sky.voice)!.click());
		await act(async () => capture()());
		expect(p.node.textContent).toContain(zh.sky.transcriptUnavailable);
		expect(p.node.textContent).not.toContain("function=desktop");
		expect(p.request.mock.calls.some(([, cmd]) => cmd.op === "task")).toBe(false);
		expect(p.submit).not.toHaveBeenCalled();
		text = "KIT CHECK 12345";
		await act(async () => capture()());
		expect(p.node.textContent).toContain(text);
		expect(p.node.textContent).not.toContain(zh.sky.transcriptUnavailable);
	} finally {
		await p.close();
		vi.unstubAllGlobals();
	}
});

it("跨任务切换后的语音回包不能恢复新桌面或调整后续云端任务，同轮新指令可正常使用", async () => {
	const capture = stubAudio();
	let reply!: () => void;
	let calls = 0;
	const p = await desktopPanel(
		async (context_id) =>
			new Promise((resolve) => {
				const call = ++calls;
				reply = () =>
					resolve({
						events: [
							{ type: "tool", id: "r" + call, context_id, value: "继续", name: "resume" },
							{ type: "tool", id: "s" + call, context_id, value: "仅要摘要", name: "steer" },
						],
					});
			}),
	);
	try {
		await p.state("paused");
		await act(async () => p.button(zh.sky.voice)!.click());
		await act(async () => capture()());
		const queued = capture();
		await p.state("cancelled");
		p.cloud.providerTurn.inputEventId = "input-B";
		await p.state("running", "", "b");
		await p.state("paused", "", "b");
		await act(async () => reply());
		expect(p.request.mock.calls.some(([, cmd]) => cmd.op === "resume")).toBe(false);
		expect(p.submit).not.toHaveBeenCalled();
		// 新任务开始时，另一段旧语音还在等待主线程处理。
		await act(async () => queued());
		await act(async () => reply());
		expect(p.request.mock.calls.some(([, cmd]) => cmd.op === "resume")).toBe(false);
		expect(p.submit).not.toHaveBeenCalled();
		await act(async () => capture()());
		await act(async () => reply());
		expect(p.request).toHaveBeenCalledWith("s", expect.objectContaining({ op: "resume", id: "b" }));
		expect(p.submit).toHaveBeenCalledExactlyOnceWith({ delivery: "steer", text: "仅要摘要" });
		// 只有乐观运行态时，语音也不能发送未指定轮次的引导。
		p.queue.steerReady = false;
		await act(async () => capture()());
		expect(p.replies.get("s3")).toMatch(/已受理.*核对.*轮次.*不要重发/);
		await act(async () => reply());
		expect(p.submit).toHaveBeenCalledOnce();
	} finally {
		await p.close();
		vi.unstubAllGlobals();
	}
});

it("任务结束保留未发送的调整，主动恢复后仍须用户提交，超长草稿保留并提示", async () => {
	const p = await desktopPanel();
	try {
		await p.state("running");
		await p.type("只读取第二行");
		await p.state("completed", "完成");
		expect(p.input().value).toBe("");
		expect(p.button(zh.sky.run)?.disabled).toBe(true);
		await act(async () => p.button(zh.sky.restoreDraft)!.click());
		expect(p.input().value).toBe("只读取第二行");
		expect(p.button(zh.sky.run)?.disabled).toBe(false);
		const text = "列".repeat(3000) + "只读";
		await p.type(text);
		expect(p.input().value).toBe(text);
		expect(p.node.textContent).toContain(zh.sky.tooLong);
		expect(p.button(zh.sky.run)?.disabled).toBe(true);
		expect(p.request.mock.calls.some(([, cmd]) => ["task", "steer"].includes(cmd.op))).toBe(false);
	} finally {
		await p.close();
	}
});

it("运行中接管可以调整并继续，显式回答沿用原任务，未提交的输入不带到下一项任务", async () => {
	const { state, node, input, type, request, button, close } = await desktopPanel();
	try {
		await state("running");
		await type("选 B");
		await state("paused");
		expect(input().value).toBe("选 B");
		expect(button(zh.sky.adjustResume)?.disabled).toBe(false);
		await act(async () => button(zh.sky.adjustResume)!.click());
		expect(request).toHaveBeenLastCalledWith("s", expect.objectContaining({ op: "steer", id: "a", text: "选 B" }));
		expect(input().value).toBe("");
		await state("needs_input", "哪个区域？");
		expect(node.textContent).toContain("哪个区域？");
		expect(button(zh.sky.resume)).toBeUndefined();
		expect(button(zh.sky.cancel)).toBeTruthy();
		await type("华东区");
		await act(async () => button(zh.sky.answerResume)!.click());
		expect(request).toHaveBeenLastCalledWith("s", expect.objectContaining({ op: "steer", id: "a", text: "华东区" }));
		await state("running");
		await type("仅查看");
		await state("blocked", "没有权限");
		expect(node.textContent).toContain(zh.sky.blocked);
		expect(button(zh.sky.run)?.disabled).toBe(true);
		await type("新目标草稿");
		await state("running", "", "b");
		expect(input().value).toBe("");
	} finally {
		await close();
	}
});

it("同任务进度尊重手动折叠，辅助核验失败不覆盖后续成功结果，新任务自动展开", async () => {
	const { state, node, send, request, close } = await desktopPanel();
	const toggle = () => node.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
	try {
		await state("running");
		await act(async () => toggle().click());
		await state("running", "查看第二行");
		expect(toggle().getAttribute("aria-expanded")).toBe("false");
		await send({ kind: "open" });
		await send({
			kind: "infer",
			id: "vision",
			payload: { messages: [{ role: "user", content: "检查画面" }], enable_thinking: true },
		});
		expect(request).toHaveBeenLastCalledWith("s", { op: "answer", id: "vision" });
		expect(node.textContent).toContain(zh.sky.visionIssue);
		expect(node.querySelector('[role="status"]')?.textContent).toContain(zh.sky.running);
		await state("completed", "已选中 B");
		expect(node.textContent).not.toContain(zh.sky.visionIssue);
		expect(node.textContent).not.toContain(zh.sky.error);
		expect(node.querySelector('[role="status"]')?.textContent).toContain(zh.sky.done);
		expect(node.textContent).toContain("已选中 B");
		await act(async () => toggle().click());
		await state("running", "检查报表", "b");
		expect(toggle().getAttribute("aria-expanded")).toBe("true");
		await state("failed", "未获得系统权限", "b");
		expect(node.textContent).toContain(zh.sky.error);
		expect(node.textContent).toContain("未获得系统权限");
	} finally {
		await close();
	}
});

it.each(["share_open", "share_renew"])("共享在 %s 回执到达之前结束，取消请求后不留临时权限", async (waiting) => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	let release!: () => void;
	const reply = new Promise<void>((resolve) => {
		release = resolve;
	});
	let reached!: () => void;
	const sent = new Promise<void>((resolve) => {
		reached = resolve;
	});
	const operations: string[] = [];
	const channel = "98fa5e73-8605-4906-a165-3bfc2efea22d";
	let active = false;
	let aborted = false;
	const client = createKitClient({
		baseUrl: "https://fixture.invalid",
		fetchImpl: async (_url, init) => {
			const input = JSON.parse(String(init?.body));
			operations.push(input.op);
			if (input.op === "share_open") active = !input.defer_activation;
			else if (input.channel === channel) active = input.op === "share_renew";
			if (input.op === waiting) {
				reached();
				await reply;
				aborted = init?.signal?.aborted === true;
			}
			return Response.json({ data: input.op === "share_open" ? { channel } : {} });
		},
	});
	const change = vi.fn();
	function Sharing({ shared }: { shared: boolean }) {
		useSkydiveSteer(client, "s", shared, false, change);
		return null;
	}
	try {
		await act(async () => root.render(<Sharing shared />));
		await sent;
		expect(active).toBe(waiting === "share_renew");
		await act(async () => root.render(<Sharing shared={false} />));
		await act(async () => release());
		expect(aborted).toBe(true);
		expect(active).toBe(false);
		expect(change).toHaveBeenLastCalledWith("inactive");
		expect(operations).toEqual(
			waiting === "share_open" ? ["share_open"] : ["share_open", "share_renew", "share_close"],
		);
	} finally {
		release();
		await act(async () => root.unmount());
		node.remove();
	}
});

it("切换会话会取消在途的共享登记，只清理迟到的旧通道并正常续期新通道", async () => {
	vi.useFakeTimers();
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	let release!: () => void;
	const gate = new Promise<void>((yes) => {
		release = yes;
	});
	const skydive = vi.fn(async (id: string, input: { op: string; channel?: string }, _signal?: AbortSignal) => {
		if (input.op === "share_open" && id === "a") await gate;
		return { channel: id };
	});
	const client = { skydive } as unknown as KitClient;
	const change = vi.fn();
	function Sharing({ id }: { id: string }) {
		const { shareReady } = useSkydiveSteer(client, id, true, false, change);
		return <output>{shareReady ? "ready" : "pending"}</output>;
	}
	try {
		await act(async () => root.render(<Sharing id="a" key="a" />));
		const signal = skydive.mock.calls[0]?.[2];
		expect(signal?.aborted).toBe(false);
		await act(async () => root.render(<Sharing id="b" key="b" />));
		expect(signal?.aborted).toBe(true);
		await act(async () => release());
		expect(skydive).toHaveBeenLastCalledWith("a", { op: "share_close", channel: "a" });
		await act(async () => vi.advanceTimersByTimeAsync(10001));
		expect(skydive).toHaveBeenLastCalledWith(
			"b",
			{ op: "share_renew", channel: "b" },
			expect.objectContaining({ aborted: false }),
		);
		expect(node.textContent).toBe("ready");
	} finally {
		await act(async () => root.unmount());
		node.remove();
		vi.useRealTimers();
	}
});

it("结束协作后迟到的麦克风事件不能重新开启共享引导，保留手动选择", async () => {
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh } } });
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const skydive = vi.fn(async () => ({ channel: "test" }));
	const client = { skydive, supports: () => true, setSessionSteer: vi.fn() } as unknown as KitClient;
	let receive!: (event: SkyEvent) => void;
	let finish!: () => void;
	const shared: SkyEvent = {
		kind: "state",
		session: "a",
		state: { source: "测试窗口", phase: "idle", automatic: false, summary: "" },
	};
	const host = {
		role: "main",
		onSkydive: (fn: typeof receive) => {
			receive = fn;
			return () => {};
		},
		skydive: async (_: string, cmd: SkyCommand) => {
			if (cmd.op === "reset")
				await new Promise<void>((resolve) => {
					finish = resolve;
				});
		},
	};
	const previous = window.kitDesktop;
	window.kitDesktop = host as unknown as Window["kitDesktop"];
	const snapshot = { tools: [] };
	const local = { controller: { subscribe: () => () => {}, getSnapshot: () => snapshot } };
	const props = { session: "a", client, agent: "测试助手", local } as unknown as ComponentProps<typeof SkydivePanel>;
	function View({ manual }: { manual: boolean }) {
		const { steer, onCollaboration } = useSteer(
			client,
			"a",
			{ session_id: "a", agent_slug: "test", created_at: "", text_steer_enabled: manual },
			vi.fn(),
			vi.fn(),
		);
		return (
			<>
				<SkydivePanel {...props} onCollaboration={onCollaboration} />
				<output>{steer?.forced ? "forced" : steer?.enabled ? "on" : "off"}</output>
			</>
		);
	}
	const state = () => node.querySelector("output")?.textContent;
	try {
		for (const manual of [false, true]) {
			await act(async () => root.render(<View manual={manual} />));
			const original = manual ? "on" : "off";
			await act(async () => receive({ kind: "invite", session: "a", text: "一起看屏" }));
			expect(state()).toBe(original);
			await act(async () => receive(shared));
			expect(state()).toBe("forced");
			await act(async () => receive({ kind: "end", session: "a" }));
			expect(state()).toBe(original);
			await act(async () => receive(shared));
			await act(async () => finish());
			expect(state()).toBe(original);
			expect(skydive.mock.calls).toEqual([
				["a", { op: "share_open", defer_activation: true }, expect.objectContaining({ aborted: true })],
				["a", { op: "share_renew", channel: "test" }, expect.objectContaining({ aborted: true })],
				["a", { op: "share_close", channel: "test" }],
			]);
			skydive.mockClear();
		}
		expect(client.setSessionSteer).not.toHaveBeenCalled();
	} finally {
		await act(async () => root.unmount());
		window.kitDesktop = previous;
		node.remove();
	}
});

it("选助手后只展开一次，切换语言或折叠不会释放共享，桌面目录无第二个授权开关", async () => {
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh }, en: { chat: en } } });
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const previous = window.kitDesktop;
	let receive!: (event: SkyEvent) => void;
	const request = vi.fn(async (_id: string, cmd: SkyCommand) => (cmd.op === "select" ? {} : undefined));
	window.kitDesktop = {
		role: "main",
		skydive: request,
		onSkydive: (fn: typeof receive) => {
			receive = fn;
			return () => {};
		},
	} as unknown as Window["kitDesktop"];
	const snapshot = {
		connected: true,
		enabled: true,
		ids: ["skydive_task"],
		tools: [{ id: "skydive_task" }],
		workspace: "Skydive",
	};
	const local = { controller: { getSnapshot: () => snapshot, subscribe: () => () => {} }, disconnect: vi.fn() };
	const skydive = vi.fn(async () => ({ channel: "share" }));
	const onOpened = vi.fn();
	const props = {
		client: { skydive },
		session: "s",
		agent: "assistant",
		local,
		onOpened,
		onCollaboration: vi.fn(),
	} as unknown as ComponentProps<typeof SkydivePanel>;
	const render = (openOnMount: boolean) =>
		act(async () =>
			root.render(
				<>
					<SkydivePanel {...props} openOnMount={openOnMount} />
					<LocalToolsButton workspace={props.local} />
				</>,
			),
		);
	try {
		await render(true);
		expect(onOpened).toHaveBeenCalledOnce();
		expect(node.querySelector('[data-testid="local-permission-trigger"]')).toBeNull();
		await render(false);
		await act(async () =>
			receive({
				session: "s",
				kind: "state",
				state: { source: "测试窗口", automatic: true, phase: "idle", summary: "" },
			}),
		);
		expect(node.textContent).toContain(zh.sky.unshare);
		await act(async () => {
			await i18n.changeLanguage("en");
		});
		expect(node.textContent).toContain(en.sky.unshare);
		expect(node.textContent).toContain(en.sky.auto);
		await act(async () => node.querySelector<HTMLButtonElement>("[aria-label=Skydive] button[aria-expanded]")!.click());
		expect(node.textContent).not.toContain(en.sky.unshare);
		expect(skydive.mock.calls).toEqual([
			["s", { op: "share_open", defer_activation: true }, expect.objectContaining({ aborted: false })],
			["s", { op: "share_renew", channel: "share" }, expect.objectContaining({ aborted: false })],
		]);
		expect(request.mock.calls.map(([, cmd]) => cmd.op)).not.toContain("close");
		expect(local.disconnect).not.toHaveBeenCalled();
		await act(async () => receive({ session: "s", kind: "end" }));
		expect(local.disconnect).toHaveBeenCalledTimes(1);
		expect(skydive).toHaveBeenLastCalledWith("s", { op: "share_close", channel: "share" });
	} finally {
		await act(async () => root.unmount());
		window.kitDesktop = previous;
		node.remove();
	}
});

it.each([
	["按下接管后先由语音暂停", "running", 4, "a", 5],
	["交还前再次接管同一任务", "paused", 5, "a", 7],
	["切换到另一任务", "paused", 5, "b", 5],
	["旧宿主未提供代次时接管变成交还", "running", undefined, "a", undefined],
] as const)("按钮按下后目标已变，松开不能交还控制（%s）", async (_, phase, previous, id, control) => {
	const p = await desktopPanel();
	const push = (phase: string, id: string, control?: number) =>
		p.send({ kind: "state", state: { id, control, phase, summary: "", source: "测试窗口", automatic: false } });
	try {
		await push(phase, "a", previous);
		const held = p.button(phase === "running" ? zh.sky.pause : zh.sky.resume)!;
		const cancel = p.button(zh.sky.cancel)!;
		held.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
		await push("paused", id, control);
		await act(async () => {
			held.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
			held.click();
			if (id !== "a") cancel.click();
		});
		expect(p.request.mock.calls.filter(([, cmd]) => cmd.op === "resume" || cmd.op === "cancel")).toEqual([]);
		await act(async () => p.button(zh.sky.resume)!.click());
		expect(p.request).toHaveBeenLastCalledWith("s", expect.objectContaining({ op: "resume", id, control }));
	} finally {
		await p.close();
	}
});

it("同一任务的进度刷新不打断接管按钮的当前手势和键盘焦点", async () => {
	const p = await desktopPanel();
	try {
		await p.state("running");
		const held = p.button(zh.sky.pause)!;
		held.focus();
		await p.state("observing", "正在读取新的画面");
		expect(document.activeElement).toBe(held);
		await act(async () => held.click());
		expect(p.request).toHaveBeenLastCalledWith("s", expect.objectContaining({ op: "pause", id: "a" }));
	} finally {
		await p.close();
	}
});

it("桌面输入框 Enter 提交一次，中文选词、修饰键、长按不提交，接管与交还操作独立", async () => {
	const p = await desktopPanel();
	const enter = (init: KeyboardEventInit = {}) =>
		p.input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
	try {
		await p.state("completed");
		await p.type("杭州天气");
		await act(async () => {
			enter({ isComposing: true });
			enter({ keyCode: 229 });
			enter({ shiftKey: true });
			enter({ repeat: true });
		});
		expect(p.request.mock.calls.filter(([, cmd]) => cmd.op === "task")).toHaveLength(0);
		await act(async () => {
			enter();
			enter();
		});
		const tasks = p.request.mock.calls.filter(([, cmd]) => cmd.op === "task");
		expect(tasks).toHaveLength(1);
		expect(tasks[0]?.[1]).toMatchObject({ text: "杭州天气" });
		await p.state("running");
		await act(async () => p.button(zh.sky.pause)!.click());
		expect(p.request).toHaveBeenLastCalledWith("s", expect.objectContaining({ op: "pause" }));
		await p.state("paused", "当前已接管");
		await act(async () => p.button(zh.sky.resume)!.click());
		expect(p.request).toHaveBeenLastCalledWith("s", expect.objectContaining({ op: "resume", id: "a" }));
		await p.type("只读");
		await act(async () => {
			enter();
		});
		expect(p.request).toHaveBeenLastCalledWith("s", expect.objectContaining({ op: "steer", id: "a", text: "只读" }));
	} finally {
		await p.close();
	}
});

it("首次选中会话仅在桌面明确注册成功后提示快捷键，旧客户端提示使用按钮", async () => {
	const p = await desktopPanel(undefined, Promise.resolve({ takeoverShortcut: true }));
	try {
		await p.send({ kind: "open" });
		expect(p.node.textContent).toContain(zh.sky.privacy);
		expect(p.node.textContent).toContain("⌘⇧Esc");
		await p.state("running");
		expect(p.node.textContent).not.toContain("⌘⇧Esc");
		expect(p.node.textContent).toContain(zh.sky.privacyButtonOnly);
	} finally {
		await p.close();
	}
});

it("注册失败时迟到的连接回执不能覆盖接管提示，按钮和语音仍然可用", async () => {
	const capture = stubAudio();
	let finish!: () => void;
	const p = await desktopPanel(
		async (context_id) => ({ events: [{ type: "tool", id: "stop", context_id, value: "暂停", name: "pause" }] }),
		new Promise((resolve) => {
			finish = () => resolve({ takeoverShortcut: true });
		}),
	);
	try {
		await p.send({
			kind: "state",
			state: { id: "a", phase: "running", summary: "", source: "共享窗口", automatic: false, takeoverShortcut: false },
		});
		await act(async () => finish());
		expect(p.node.textContent).not.toContain("⌘⇧Esc");
		expect(p.node.textContent).toContain(zh.sky.privacyNoShortcut);
		await act(async () => p.button(zh.sky.pause)!.click());
		expect(p.request).toHaveBeenLastCalledWith("s", expect.objectContaining({ op: "pause", id: "a" }));
		await act(async () => p.button(zh.sky.voice)!.click());
		await act(async () => capture()());
		expect(p.request.mock.calls.filter(([, cmd]) => cmd.op === "pause")).toHaveLength(2);
		await act(async () => {
			await i18n.changeLanguage("en");
		});
		expect(p.node.textContent).toContain(en.sky.privacyNoShortcut);
		expect(p.node.textContent).not.toContain("⌘⇧Esc");
		expect(p.button(en.sky.pause)).toBeDefined();
	} finally {
		await p.close();
		vi.unstubAllGlobals();
	}
});
