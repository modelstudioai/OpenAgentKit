// @vitest-environment jsdom

import type { KitClient } from "@openagentkit/sdk/providers/kit";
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
import { useSteer } from "./use-steer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
				["a", { op: "share_open" }],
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
		expect(skydive.mock.calls).toEqual([["s", { op: "share_open" }]]);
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
