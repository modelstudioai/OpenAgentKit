// @vitest-environment jsdom

import { KitError } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useSessionInbox } from "@openagentkit/sdk/sessions/hooks";
import i18n from "i18next";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import zh from "../../i18n/locales/zh-CN/chat.ts";
import { ExperienceAddMenu } from "./experience-add-menu";
import { ExperienceSender } from "./experience-sender";
import { InboxPanel } from "./inbox";
import { useSkydiveSteer } from "./use-screen-steer";
import { useSteer } from "./use-steer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(async () => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh } } });
});

afterEach(() => {
	vi.unstubAllGlobals();
});

function RunningInput(props: Pick<ComponentProps<typeof ExperienceSender>, "steer" | "delivery">) {
	return (
		<ExperienceSender
			items={[]}
			turnRunning
			canSend={false}
			disabled={false}
			processing={false}
			onPickFile={vi.fn()}
			onDrop={vi.fn()}
			onRemove={vi.fn()}
			onSend={vi.fn()}
			onStop={vi.fn()}
			value="保留这条草稿"
			onValueChange={vi.fn()}
			{...props}
		/>
	);
}

it("登记或续期失败时保留草稿和显式排队，重试成功恢复引导，不改手动设置", async () => {
	vi.useFakeTimers();
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const send = vi.fn();
	const skydive = vi
		.fn(async (_id: string, input: { op: string }) => {
			if (input.op === "share_renew") throw Error("lost");
			return { channel: "test" };
		})
		.mockRejectedValueOnce(Error("offline"));
	const client = { supports: () => true, setSessionSteer: vi.fn(), skydive } as unknown as KitClient;
	let retry!: () => void;
	function View({
		sharing = true,
		voice = false,
		manual = false,
	}: {
		sharing?: boolean;
		voice?: boolean;
		manual?: boolean;
	}) {
		const { steer, onCollaboration } = useSteer(
			client,
			"s",
			{ session_id: "s", agent_slug: "demo", created_at: "", text_steer_enabled: manual },
			vi.fn(),
			vi.fn(),
		);
		const screen = useSkydiveSteer(client, "s", sharing, voice, onCollaboration);
		retry = screen.retryShare;
		return <RunningInput steer={steer} delivery={{ busy: false, send }} />;
	}
	const primary = () => node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
	const queue = () => node.querySelector<HTMLButtonElement>('[data-slot="button-group"] button[type="button"]')!;
	try {
		await act(async () => root.render(<View />));
		expect(primary().disabled).toBe(true);
		expect(queue().disabled).toBe(false);
		await act(async () => queue().click());
		expect(send).toHaveBeenCalledWith("保留这条草稿", "next_turn", []);
		await act(async () => retry());
		expect(primary().disabled).toBe(false);
		expect(primary().textContent).toBe(zh.inbox.steer);
		await act(async () => vi.advanceTimersByTimeAsync(10_001));
		expect(primary().disabled).toBe(true);
		expect(queue().disabled).toBe(false);
		await act(async () => root.render(<View voice />));
		expect(primary().disabled).toBe(false);
		await act(async () => root.render(<View manual />));
		expect(primary().disabled).toBe(false);
		await act(async () => root.render(<View sharing={false} />));
		expect(primary().textContent).toBe(zh.inbox.queue);
		expect(client.setSessionSteer).not.toHaveBeenCalled();
		expect(skydive.mock.calls.map(([, input]) => input.op)).toEqual([
			"share_open",
			"share_open",
			"share_renew",
			"share_close",
		]);
		expect(send).toHaveBeenCalledOnce();
	} finally {
		await act(async () => root.unmount());
		node.remove();
		vi.useRealTimers();
	}
});

it("明确拒绝排队时提示原因并保留引导，下一轮恢复，其他冲突仍提示未确认", async () => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const sendMessage = vi
		.fn(async () => ({ session_id: "s", accepted: true, event_ids: ["e"] }))
		.mockRejectedValueOnce(new KitError("conflict", "blocked", { details: { reason: "inbox_turn_running" } }))
		.mockRejectedValueOnce(new KitError("conflict", "unknown"));
	const client = { supports: () => true, inbox: async () => ({ items: [] }), sendMessage } as unknown as KitClient;
	function View({ running = true, enabled = false }: { running?: boolean; enabled?: boolean }) {
		const queue = useSessionInbox(client, "s", running);
		return (
			<>
				<InboxPanel queue={queue} />
				{running && (
					<RunningInput
						steer={{ enabled, forced: false, pending: false, onChange: vi.fn() }}
						delivery={{
							busy: queue.busy,
							queueBlocked: queue.queueBlocked,
							send: (text, delivery) => void queue.submit({ text, delivery }),
						}}
					/>
				)}
			</>
		);
	}
	const primary = () => node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
	try {
		await act(async () => root.render(<View />));
		await act(async () => primary().click());
		expect(node.textContent).toContain(zh.inbox.turnRunning);
		expect(node.textContent).toContain("保留这条草稿");
		expect(primary().disabled).toBe(true);
		await act(async () => root.render(<View enabled />));
		expect(primary().disabled).toBe(false);
		expect(node.querySelector<HTMLButtonElement>('[data-slot="button-group"] button[type="button"]')!.disabled).toBe(
			true,
		);
		await act(async () => root.render(<View running={false} />));
		expect(node.textContent).not.toContain(zh.inbox.turnRunning);
		await act(async () => root.render(<View />));
		expect(primary().disabled).toBe(false);
		await act(async () => primary().click());
		expect(node.textContent).toContain(zh.inbox.error);
		expect(sendMessage).toHaveBeenCalledTimes(2);
	} finally {
		await act(async () => root.unmount());
		node.remove();
	}
});

it("添加菜单可切换本会话引导，Skydive 协作期间锁定且解释原因", async () => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const onChange = vi.fn();
	const render = (forced: boolean) =>
		act(async () => {
			root.render(
				<ExperienceAddMenu
					steer={{ enabled: forced, forced, pending: false, onChange }}
					skills={[]}
					draftSkills={[]}
					mcpServers={[]}
					onToggleSkill={vi.fn()}
					onPickFile={vi.fn()}
				/>,
			);
		});
	const item = () => document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
	try {
		await render(false);
		await act(async () => {
			node.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(item().getAttribute("aria-checked")).toBe("false");
		await act(async () => item().click());
		expect(onChange).toHaveBeenCalledWith(true);
		await render(true);
		expect(item().textContent).toContain(zh.inbox.steerForced);
		expect(item().getAttribute("aria-checked")).toBe("true");
		expect(item().getAttribute("aria-disabled")).toBe("true");
		await act(async () => item().click());
		expect(onChange).toHaveBeenCalledOnce();
	} finally {
		await act(async () => root.unmount());
		node.remove();
	}
});

it("运行中 Enter 跟随会话设置，切换中禁止误发，单次排队不改变引导偏好", async () => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const send = vi.fn();
	const normal = vi.fn();
	const control = { enabled: true, forced: false, pending: false, onChange: vi.fn() };
	const render = (steer?: typeof control, running = true) =>
		act(async () => {
			root.render(
				<ExperienceSender
					items={[]}
					turnRunning={running}
					canSend={!running}
					disabled={false}
					processing={false}
					onPickFile={vi.fn()}
					onDrop={vi.fn()}
					onRemove={vi.fn()}
					onSend={normal}
					onStop={vi.fn()}
					value="补充"
					onValueChange={vi.fn()}
					steer={steer}
					delivery={running ? { busy: false, send } : undefined}
				/>,
			);
		});
	const enter = (opts?: KeyboardEventInit) =>
		act(async () => {
			node
				.querySelector('[aria-multiline="true"]')!
				.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...opts }));
		});
	const primary = () => node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
	const original = document.execCommand;
	document.execCommand = vi.fn(() => true);
	try {
		await render();
		expect(primary().textContent).toBe(zh.inbox.queue);
		await enter();
		await render({ ...control, pending: true });
		expect(primary().disabled).toBe(true);
		await enter();
		await render(control);
		expect(primary().textContent).toBe(zh.inbox.steer);
		await enter({ isComposing: true });
		await enter({ shiftKey: true });
		await enter();
		const queue = node.querySelector<HTMLButtonElement>('[data-slot="button-group"] button[type="button"]')!;
		expect(queue.textContent).toBe(zh.inbox.queue);
		await act(async () => queue.click());
		await enter();
		await render({ ...control, enabled: false });
		await enter();
		await render(control, false);
		await enter();
		expect(send.mock.calls.map(([, mode]) => mode)).toEqual(["next_turn", "steer", "next_turn", "steer", "next_turn"]);
		expect(normal).toHaveBeenCalledOnce();
		expect(control.onChange).not.toHaveBeenCalled();
	} finally {
		document.execCommand = original;
		await act(async () => root.unmount());
		node.remove();
	}
});

it("引导默认隐藏，开启后可直接引导或引导等待项，不影响编辑、撤回和停止", async () => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const msg = { text: "只看华东", editable: true, event_id: "evt_1", seq: 1, version: 0 };
	const sendMessage = vi.fn(async () => ({ session_id: "s", accepted: true, event_ids: ["e"] }));
	const updateInbox = vi.fn(async () => ({ accepted: true }));
	const client = {
		sendMessage,
		updateInbox,
		inbox: async () => ({ items: [msg] }),
		supports: () => true,
	} as unknown as KitClient;
	const stop = vi.fn();
	function UI({ running = true, steer = false }: { running?: boolean; steer?: boolean }) {
		const queue = useSessionInbox(client, "s", running);
		return (
			<>
				<InboxPanel queue={queue} steerEnabled={steer} />
				<ExperienceSender
					steer={{ enabled: steer, forced: false, pending: false, onChange: vi.fn() }}
					items={[]}
					turnRunning
					canSend={false}
					disabled={false}
					processing={false}
					onPickFile={vi.fn()}
					onDrop={vi.fn()}
					onRemove={vi.fn()}
					onSend={vi.fn()}
					onStop={stop}
					value="补充"
					onValueChange={vi.fn()}
					delivery={{ busy: queue.busy, send: (text, delivery) => void queue.submit({ text, delivery }) }}
				/>
			</>
		);
	}
	const click = async (label: string, idx = 0) =>
		act(async () => {
			const btn = Array.from(node.querySelectorAll("button")).filter(
				(el) => (el.getAttribute("aria-label") ?? el.textContent) === label,
			)[idx];
			expect(btn?.disabled).toBe(false);
			btn?.click();
		});
	try {
		await act(async () => root.render(<UI />));
		expect(node.textContent).not.toContain(zh.inbox.steer);
		const toggle = node.querySelector<HTMLButtonElement>("button[aria-controls][aria-expanded]");
		expect(toggle?.textContent).toContain("等待队列");
		await act(async () => toggle?.click());
		expect(toggle?.getAttribute("aria-expanded")).toBe("false");
		await act(async () => toggle?.click());
		await click("编辑");
		expect(document.activeElement).toBe(node.querySelector('textarea[aria-label="编辑"]'));
		await act(async () => {
			document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(updateInbox).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(toggle);
		await act(async () => root.render(<UI steer />));
		await click("排队");
		await click("引导", 1);
		expect(sendMessage.mock.calls).toMatchObject([
			["s", { delivery: "next_turn", text: "补充" }],
			["s", { delivery: "steer", text: "补充" }],
		]);
		await click("编辑");
		await click("保存");
		await click("引导");
		await click("撤回");
		expect(updateInbox.mock.calls).toMatchObject([
			["s", { action: "edit", event_id: "evt_1", expected_version: 0 }],
			["s", { action: "steer", event_id: "evt_1" }],
			["s", { action: "withdraw", event_id: "evt_1" }],
		]);
		expect(stop).not.toHaveBeenCalled();
		await click("引导", 1);
		expect(node.textContent).toContain(zh.inbox.sent);
		await act(async () => root.render(<UI running={false} />));
		expect(node.textContent).not.toContain(zh.inbox.sent);
	} finally {
		await act(async () => root.unmount());
		node.remove();
	}
});
