// @vitest-environment jsdom

import { createSessionStore } from "@openagentkit/sdk/chat";
import { KitError } from "@openagentkit/sdk/protocol";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { KitProvider } from "@openagentkit/sdk/providers/kit/react";
import { createRequest } from "@openagentkit/sdk/request";
import { useSessionDetails, useSessionInbox } from "@openagentkit/sdk/sessions/hooks";
import type { QuotaExceededDetails } from "@openagentkit/sdk/usage";
import i18n from "i18next";
import { act, type ComponentProps, useState } from "react";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import zh from "../../i18n/locales/zh-CN/chat.ts";
import usage from "../../i18n/locales/zh-CN/usage.ts";
import { createExampleClient } from "../../lib/backend.ts";
import { useRefreshOnFocus } from "../../lib/use-refresh-on-focus.ts";
import { QuotaBanner } from "../usage/quota-banner";
import { ExperienceAddMenu } from "./experience-add-menu";
import { ExperienceSender } from "./experience-sender";
import { InboxPanel } from "./inbox";
import { useConversationAccess } from "./use-conversation-access";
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
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh, usage } } });
});

afterEach(() => {
	vi.unstubAllGlobals();
});

function RunningInput(
	props: Partial<Pick<ComponentProps<typeof ExperienceSender>, "steer" | "delivery" | "value" | "disabled">>,
) {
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

it("SSE 重连只恢复查询，保留投递锁和原回执，切换会话后隔离旧回执", async () => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const inbox = vi.fn(async () => ({ items: [] }));
	let finish!: () => void;
	const sendMessage = vi.fn(async (id: string, input: { client_message_id: string }) => {
		await new Promise<void>((resolve) => {
			finish = resolve;
		});
		return { session_id: id, accepted: true, event_ids: [input.client_message_id] };
	});
	const client = { supports: () => true, inbox, sendMessage } as unknown as KitClient;
	let queue!: ReturnType<typeof useSessionInbox>;
	function View({ id, connected }: { id: string | null; connected: boolean }) {
		queue = useSessionInbox(client, id, true, { connected });
		return null;
	}
	const render = (id: string | null, connected: boolean) =>
		act(async () => root.render(<View id={id} connected={connected} />));
	const submit = () => queue.submit({ delivery: "next_turn", text: "只提交一次" });
	let pending!: Promise<boolean>;
	// 局域网 HTTP 浏览器没有 randomUUID。两次主动提交仍需不同的去重 ID。
	vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
	try {
		await render(null, false);
		expect(queue.busy).toBe(false);
		await render("s", true);
		await act(async () => {
			pending = submit();
		});
		await render("s", false);
		expect(inbox).toHaveBeenCalledOnce();
		await render("s", true);
		expect(inbox).toHaveBeenCalledTimes(2);
		expect(queue.busy).toBe(true);
		expect(await submit()).toBe(false);
		await act(async () => {
			finish();
			expect(await pending).toBe(true);
		});
		expect(queue.notice).toBe("queued");
		const previousSubmit = queue.submit;
		await render("s", false);
		expect(await previousSubmit({ delivery: "next_turn", text: "断线前的延迟回调" })).toBe(false);
		await render("s", true);
		expect(sendMessage).toHaveBeenCalledOnce();
		await act(async () => {
			pending = submit();
		});
		await render("other", true);
		await act(async () => {
			finish();
			expect(await pending).toBe(false);
		});
		expect(queue.notice).toBeNull();
		expect(queue.busy).toBe(false);
		const ids = sendMessage.mock.calls.map(([, input]) => input.client_message_id);
		expect(ids.every((id) => !!id && id.length <= 128)).toBe(true);
		expect(new Set(ids).size).toBe(2);
	} finally {
		await act(async () => root.unmount());
		node.remove();
	}
});

it.each([503, 403])("聚焦读取会话返回 %i，只有临时失败能沿用同会话在途回执", async (status) => {
	vi.useFakeTimers();
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const write = pauseRequest();
	const read = pauseRequest();
	let attempts = 0;
	let writes = 0;
	const fetchImpl: typeof fetch = async (url, init) => {
		if (init?.method === "POST") {
			writes++;
			await write.promise;
			return Response.json({ data: { session_id: "s", accepted: true, event_ids: ["guide"], turn_unconfirmed: true } });
		}
		if (String(url).endsWith("/inbox")) return Response.json({ data: { items: [] } });
		if (++attempts === 2) return new Response(null, { status });
		if (attempts === 3) await read.promise;
		return Response.json({ data: { session_id: "s", permission: "write" } });
	};
	const client = createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl }));
	const provider: ChatProvider = {
		...client,
		stream: async (sessionId, options) => {
			options?.onReady?.({ sessionId, replayed: 0 });
			await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve()));
		},
	};
	const accessInput = { client, provider, sessionId: "s", reloadAgents: vi.fn(), reloadSessions: vi.fn() };
	let access!: ReturnType<typeof useConversationAccess>;
	let queue!: ReturnType<typeof useSessionInbox>;
	function View() {
		access = useConversationAccess(accessInput);
		queue = useSessionInbox(client, access.receiptSessionId, true, {
			connected: access.canExecute && access.chat.connected,
			expectedTurnId: "r",
			expectedTurnBoundary: null,
			expectedTurnInputId: "i",
		});
		return access.readableSessionId ? <InboxPanel queue={queue} /> : null;
	}
	const focus = () =>
		act(async () => {
			window.dispatchEvent(new Event("focus"));
			await vi.advanceTimersByTimeAsync(301);
		});
	const input = { delivery: "steer", text: "补充一次" } as const;
	let pending!: Promise<boolean>;
	try {
		await act(async () => root.render(<View />));
		const submit = queue.submit;
		await act(async () => {
			pending = submit(input);
		});
		expect(writes).toBe(1);
		await focus();
		expect(access.canExecute).toBe(false);
		expect(access.receiptSessionId).toBe(status === 503 ? "s" : null);
		await focus();
		expect(access.canExecute).toBe(false);
		expect(await queue.submit(input)).toBe(false);
		await act(async () => read.resolve());
		expect(access.canExecute).toBe(true);
		expect(queue.busy).toBe(status === 503);
		await act(async () => {
			write.resolve();
			expect(await pending).toBe(status === 503);
		});
		expect(node.textContent?.includes(zh.inbox.turnUnconfirmed)).toBe(status === 503);
		expect(writes).toBe(1);
	} finally {
		await act(async () => root.unmount());
		node.remove();
		vi.useRealTimers();
	}
});

it.each(["直接引导", "转引导"])("%s 已受理但轮次未核实，切轮和重读队列都不重复发送", async (mode) => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const direct = mode === "直接引导";
	const item = { text: "等待中", editable: true, event_id: "e", seq: 1, version: 0 };
	const writes: string[] = [];
	let failedRead = false;
	const fetchImpl: typeof fetch = async (url, init) => {
		if (init?.method === "POST") {
			writes.push(new URL(String(url)).pathname);
			const receipt = { accepted: true, turn_unconfirmed: true };
			return Response.json({ data: direct ? { ...receipt, session_id: "s", event_ids: ["guide"] } : receipt });
		}
		if (writes.length && !failedRead) {
			failedRead = true;
			return new Response(null, { status: 503 });
		}
		return Response.json({ data: { items: writes.length || direct ? [] : [item] } });
	};
	const client = createExampleClient(createRequest({ baseUrl: "https://api.example.test", fetchImpl }));
	function View({ running }: { running: boolean }) {
		const [draft, setDraft] = useState("只给本轮的补充");
		const queue = useSessionInbox(client, "s", running, {
			expectedTurnId: "A",
			expectedTurnBoundary: null,
			expectedTurnInputId: "input-A",
		});
		async function send(text: string, delivery: "next_turn" | "steer") {
			if (await queue.submit({ text, delivery })) setDraft("");
		}
		return (
			<>
				<InboxPanel queue={queue} steerEnabled />
				{direct && (
					<RunningInput
						value={draft}
						steer={{ enabled: true, forced: false, pending: false, onChange: vi.fn() }}
						delivery={{ busy: queue.busy, send }}
					/>
				)}
			</>
		);
	}
	const click = (label: string) =>
		act(async () =>
			Array.from(node.querySelectorAll("button"))
				.find((b) => b.textContent === label)!
				.click(),
		);
	try {
		await act(async () => root.render(<View running />));
		expect(node.textContent).toContain(direct ? "只给本轮的补充" : item.text);
		await click(zh.inbox.steer);
		expect(node.textContent).not.toContain("只给本轮的补充");
		expect(node.textContent).not.toContain(zh.inbox.sent);
		expect(node.textContent).toContain(zh.inbox.turnUnconfirmed);
		expect(node.textContent).toContain(zh.inbox.retry);
		await click(zh.inbox.retry);
		expect(node.textContent).not.toContain(item.text);
		expect(node.textContent).not.toContain(zh.inbox.retry);
		await act(async () => root.render(<View running={false} />));
		const warning = Array.from(node.querySelectorAll('[role="status"]')).find(
			(element) => element.textContent === zh.inbox.turnUnconfirmed,
		);
		expect(warning?.classList.contains("sr-only")).toBe(false);
		expect(writes).toEqual([`/api/kit/sessions/s/${direct ? "messages" : "inbox"}`]);
	} finally {
		await act(async () => root.unmount());
		node.remove();
	}
});

it.each(["next_turn", "steer"] as const)("%s 超额后保留草稿，仍可撤回，核对恢复后须手动重发", async (delivery) => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const details = {
		metric: "tokens",
		month: "2026-12",
		limit: 100,
		used: 101,
		remaining: 0,
		reset_at: "2027-01-01T00:00:00Z",
	};
	const sendMessage = vi
		.fn(async () => ({ session_id: "s", accepted: true, event_ids: ["e"] }))
		.mockRejectedValueOnce(new KitError("quota_exceeded", "已超额", { details }));
	const updateInbox = vi.fn(async () => ({ accepted: true }));
	const limits = { monthly_tokens: 100, monthly_active_seconds: null, daily_tokens: null, daily_active_seconds: null };
	const usageLimits = vi
		.fn(async () => ({ limits, tokens: { status: "ok" } }))
		.mockResolvedValueOnce({ limits, tokens: { status: "exceeded" } });
	const client = {
		supports: () => true,
		inbox: async () => ({ items: [] }),
		sendMessage,
		updateInbox,
		usageLimits,
	} as unknown as KitClient;
	let queue!: ReturnType<typeof useSessionInbox>;
	function View() {
		const [quota, setQuota] = useState<QuotaExceededDetails | null>(null);
		const [draft, setDraft] = useState("保留这条草稿");
		queue = useSessionInbox(client, "s", true, {
			expectedTurnId: "run-a",
			expectedTurnBoundary: null,
			quotaBlocked: !!quota,
			onQuotaExceeded: setQuota,
		});
		async function send(text: string, mode: "next_turn" | "steer") {
			if (await queue.submit({ delivery: mode, text })) setDraft("");
		}
		return (
			<>
				{quota && <QuotaBanner details={quota} onRecovered={() => setQuota(null)} onOpenUsage={vi.fn()} />}
				<InboxPanel queue={queue} />
				<RunningInput
					disabled={!!quota}
					value={draft}
					steer={{ enabled: delivery === "steer", forced: false, pending: false, onChange: vi.fn() }}
					delivery={{ busy: queue.busy, send }}
				/>
			</>
		);
	}
	const banner = () => node.querySelector('[data-testid="quota-banner"]');
	const recheck = () => act(async () => banner()!.querySelector("button")!.click());
	const primary = () => node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
	try {
		await act(async () =>
			root.render(
				<KitProvider client={client}>
					<View />
				</KitProvider>,
			),
		);
		await act(async () => primary().click());
		expect(sendMessage).toHaveBeenCalledWith("s", expect.objectContaining({ delivery, text: "保留这条草稿" }));
		expect(primary().disabled).toBe(true);
		expect(banner()?.textContent).toContain("101/100");
		expect(node.textContent).not.toContain(zh.inbox.error);
		expect(node.textContent).toContain("保留这条草稿");
		await act(async () => {
			expect(await queue.submit({ action: "withdraw", event_id: "e" })).toBe(true);
		});
		await recheck();
		expect(primary().disabled).toBe(true);
		expect(await queue.submit({ delivery, text: "语音发起" })).toBe(false);
		expect(await queue.submit({ action: "steer", event_id: "e" })).toBe(false);
		expect(updateInbox).toHaveBeenCalledOnce();
		await recheck();
		expect(banner()).toBeNull();
		expect(sendMessage).toHaveBeenCalledOnce();
		await act(async () => primary().click());
		expect(sendMessage).toHaveBeenCalledTimes(2);
		expect(node.textContent).not.toContain("保留这条草稿");
	} finally {
		await act(async () => root.unmount());
		node.remove();
	}
});

function pauseRequest() {
	let resolve!: () => void;
	const promise = new Promise<void>((ready) => {
		resolve = ready;
	});
	return { promise, resolve };
}

it.each([false, true])("保存引导时 SSE 断开，恢复后核对偏好且不重发 PATCH（丢失回执 %s）", async (lost) => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const patch = pauseRequest();
	const read = pauseRequest();
	const send = vi.fn();
	const failure = vi.fn();
	const saved = { session_id: "s", agent_slug: "demo", created_at: "", text_steer_enabled: true };
	const setSessionSteer = vi.fn(async (_id: string, _enabled: boolean, signal: AbortSignal) => {
		await patch.promise;
		signal.throwIfAborted();
		if (lost) throw Error("ack");
		return saved;
	});
	const client = { supports: () => true, setSessionSteer } as unknown as KitClient;
	const reload = vi.fn(async () => {
		await read.promise;
		return saved;
	});
	let control!: NonNullable<ReturnType<typeof useSteer>["steer"]>;
	function View({ connected }: { connected: boolean }) {
		const [detail, setDetail] = useState({ ...saved, text_steer_enabled: false });
		const { steer } = useSteer(
			client,
			"s",
			detail,
			async (options) => {
				const next = await reload();
				setDetail(next);
				options?.onVerified?.(next);
				return next;
			},
			failure,
			connected,
		);
		control = steer!;
		return <RunningInput steer={steer} delivery={{ busy: false, send }} />;
	}
	const primary = () => node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
	try {
		await act(async () => root.render(<View connected />));
		await act(async () => {
			void control.onChange(true);
		});
		await act(async () => root.render(<View connected={false} />));
		await act(async () => patch.resolve());
		expect(setSessionSteer.mock.calls[0]?.[2].aborted).toBe(false);
		await act(async () => root.render(<View connected />));
		expect(primary().disabled).toBe(true);
		await act(async () => read.resolve());
		expect(primary().textContent).toBe(zh.inbox.steer);
		await act(async () => primary().click());
		expect(send.mock.calls[0]?.[1]).toBe("steer");
		expect(setSessionSteer).toHaveBeenCalledOnce();
		expect(reload).toHaveBeenCalledOnce();
		expect(failure).toHaveBeenCalledTimes(lost ? 1 : 0);
	} finally {
		await act(async () => root.unmount());
		node.remove();
	}
});

it.each([true, false])("写后回读被聚焦刷新取代，在最新详情确认之前 Enter 不能误投（开启 %s）", async (enabled) => {
	vi.useFakeTimers();
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const patch = pauseRequest();
	const latest = pauseRequest();
	const send = vi.fn();
	const failure = vi.fn();
	let saved = false;
	const setSessionSteer = vi.fn(async () => {
		await patch.promise;
		saved = true;
		throw Error("lost acknowledgement");
	});
	const session = vi.fn(async (id: string, signal: AbortSignal) => {
		if (saved)
			await Promise.race([
				latest.promise,
				new Promise<void>((_, reject) =>
					signal.addEventListener("abort", () => reject(Error("superseded")), { once: true }),
				),
			]);
		return { session_id: id, agent_slug: "demo", created_at: "", text_steer_enabled: saved ? enabled : !enabled };
	});
	const client = { supports: () => true, setSessionSteer, session } as unknown as KitClient;
	let control!: NonNullable<ReturnType<typeof useSteer>["steer"]>;
	function View() {
		const details = useSessionDetails({ client, sessionId: "s" });
		useRefreshOnFocus(details.reload);
		const { steer } = useSteer(client, "s", details.data ?? null, details.reload, failure);
		control = steer!;
		return <RunningInput steer={steer} delivery={{ busy: false, steerReady: true, send }} />;
	}
	const focus = () =>
		act(async () => {
			window.dispatchEvent(new Event("focus"));
			await vi.advanceTimersByTimeAsync(301);
		});
	const enter = () =>
		act(async () => {
			node
				.querySelector('[aria-multiline="true"]')!
				.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});
	try {
		await act(async () => root.render(<View />));
		await act(async () => {
			void control.onChange(enabled);
		});
		await focus();
		await act(async () => patch.resolve());
		await focus();
		expect(session).toHaveBeenCalledTimes(4);
		expect(control.pending).toBe(true);
		await enter();
		expect(send).not.toHaveBeenCalled();
		await act(async () => latest.resolve());
		expect(control).toMatchObject({ enabled, pending: false });
		await enter();
		expect(send).toHaveBeenCalledExactlyOnceWith("保留这条草稿", enabled ? "steer" : "next_turn", undefined);
		expect(setSessionSteer).toHaveBeenCalledOnce();
	} finally {
		await act(async () => root.unmount());
		node.remove();
		vi.useRealTimers();
	}
});

it("登记或续期失败时保留草稿和显式排队，重试成功恢复引导，不改手动设置", async () => {
	vi.useFakeTimers();
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const send = vi.fn();
	let renewals = 0;
	const skydive = vi
		.fn(async (_id: string, input: { op: string }) => {
			if (input.op === "share_renew" && ++renewals === 2) throw Error("lost");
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
		const queue = useSessionInbox(client, "s", running, { expectedTurnId: "run-a", expectedTurnBoundary: null });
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

it("新轮受理至 running 到达前保留草稿与显式排队，核实轮次后才能直接或从等待项引导", async () => {
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	const store = createSessionStore("s");
	store.setConnection("connected");
	const pending = store.beginTurn({ text: "A" });
	store.acknowledgePending(pending.messageId, ["a"], pending.generation);
	store.applyEvent({ event_id: "a", type: "message", role: "user", content: [{ type: "text", text: "A" }] });
	const item = { event_id: "B", seq: 1, version: 1, text: "下一项", editable: true };
	const sendMessage = vi.fn(async () => ({ session_id: "s", accepted: true, event_ids: ["e"] }));
	const updateInbox = vi.fn(async () => ({ accepted: true }));
	const client = {
		supports: () => true,
		sendMessage,
		updateInbox,
		inbox: async () => ({ items: [item] }),
	} as unknown as KitClient;
	let queue!: ReturnType<typeof useSessionInbox>;
	function View() {
		const { providerTurn, turnRunning } = store.getSnapshot();
		const target = providerTurn?.status === "active" ? providerTurn : undefined;
		queue = useSessionInbox(client, "s", turnRunning, {
			expectedTurnId: target?.startEventId,
			expectedTurnInputId: target?.inputEventId ?? null,
			expectedTurnBoundary: target?.previousEndEventId,
		});
		return (
			<>
				<InboxPanel queue={queue} steerEnabled />
				<RunningInput
					steer={{ enabled: true, forced: false, pending: false, onChange: vi.fn() }}
					delivery={{
						busy: queue.busy,
						steerReady: queue.steerReady,
						send: (text, delivery) => void queue.submit({ text, delivery }),
					}}
				/>
			</>
		);
	}
	const primary = () => node.querySelector<HTMLButtonElement>('button[type="submit"]')!;
	const enter = () =>
		act(async () => {
			node
				.querySelector('[aria-multiline="true"]')!
				.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});
	const rowButton = () =>
		Array.from(node.querySelectorAll<HTMLButtonElement>('[role="region"] button')).find(
			(button) => button.textContent === zh.inbox.steer,
		);
	try {
		await act(async () => root.render(<View />));
		expect(store.getSnapshot().phase).toBe("running");
		expect(primary().disabled).toBe(true);
		expect(rowButton()).toBeUndefined();
		await enter();
		expect(node.textContent).toContain("保留这条草稿");
		expect(await queue.submit({ delivery: "steer", text: "语音补充" })).toBe(false);
		expect(await queue.submit({ action: "steer", event_id: "B" })).toBe(false);
		expect(sendMessage).not.toHaveBeenCalled();
		expect(updateInbox).not.toHaveBeenCalled();
		const enqueue = node.querySelector<HTMLButtonElement>('[data-slot="button-group"] button[type="button"]')!;
		expect(enqueue.disabled).toBe(false);
		await act(async () => enqueue.click());
		expect(sendMessage.mock.calls[0]?.at(1)).toMatchObject({ delivery: "next_turn" });
		expect(sendMessage.mock.calls[0]?.at(1)).not.toHaveProperty("expected_turn_boundary");
		expect(sendMessage.mock.calls[0]?.at(1)).not.toHaveProperty("expected_turn_input_id");
		store.applyEvent({ event_id: "run", type: "session_status", metadata: { status: "running" } });
		await act(async () => root.render(<View />));
		expect(primary().disabled).toBe(false);
		await enter();
		expect(sendMessage.mock.calls[1]?.at(1)).toMatchObject({
			delivery: "steer",
			expected_turn_id: "run",
			expected_turn_boundary: null,
			expected_turn_input_id: "a",
		});
		await act(async () => rowButton()!.click());
		expect(updateInbox.mock.calls[0]?.at(1)).toMatchObject({
			action: "steer",
			expected_turn_id: "run",
			expected_turn_boundary: null,
			expected_turn_input_id: "a",
		});
		// 回放缺失中间终态，不能将原位 running 之后的 B 一律视为 A 的补充。
		store.beginReplay();
		store.applyEvent({ event_id: "a", type: "message", role: "user" });
		store.applyEvent({ event_id: "run", type: "session_status", metadata: { status: "running" } });
		store.applyEvent({ event_id: "b", type: "message", role: "user", metadata: { kit_delivery: "next_turn" } });
		store.finishReplay();
		await act(async () => root.render(<View />));
		expect(store.getSnapshot().phase).toBe("running");
		expect(primary().disabled).toBe(true);
		expect(rowButton()).toBeUndefined();
		expect(await queue.submit({ delivery: "steer", text: "旧语音" })).toBe(false);
		expect(await queue.submit({ action: "steer", event_id: "B" })).toBe(false);
		expect(sendMessage).toHaveBeenCalledTimes(2);
		expect(updateInbox).toHaveBeenCalledOnce();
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
		const queue = useSessionInbox(client, "s", running, {
			expectedTurnId: "run-a",
			expectedTurnBoundary: "end-before",
		});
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
			["s", { delivery: "steer", text: "补充", expected_turn_id: "run-a", expected_turn_boundary: "end-before" }],
		]);
		expect(sendMessage.mock.calls[0]?.at(1)).not.toHaveProperty("expected_turn_id");
		await click("编辑");
		await click("保存");
		await click("引导");
		await click("撤回");
		expect(updateInbox.mock.calls).toMatchObject([
			["s", { action: "edit", event_id: "evt_1", expected_version: 0 }],
			["s", { action: "steer", event_id: "evt_1", expected_turn_id: "run-a", expected_turn_boundary: "end-before" }],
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
