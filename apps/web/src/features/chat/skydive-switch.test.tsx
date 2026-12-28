// @vitest-environment jsdom

import type { AgentSummary } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { KitProvider } from "@openagentkit/sdk/providers/kit/react";
import i18n from "i18next";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import { expect, it, vi } from "vitest";
import zh from "../../i18n/locales/zh-CN/chat.ts";
import type { SkyEvent } from "../../lib/host";
import { type NavigateFn, useRoute } from "../../lib/use-route";
import { SkydivePanel } from "./skydive-panel";
import { SkySwitch, useSkydiveEntry } from "./skydive-switch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("全局快捷键和切换助手在目标会话首次连接后展开一次，普通导航不重开", async () => {
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh } } });
	const previous = window.kitDesktop;
	const path = window.location.href;
	const listeners = new Set<(event: SkyEvent) => void>();
	const skydive = vi.fn(async () => ({}));
	window.kitDesktop = {
		role: "main",
		skydive,
		onSkydive: (listener: (event: SkyEvent) => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	} as unknown as Window["kitDesktop"];
	const reload = vi.fn();
	const agents = [
		{ slug: "writer", display_name: "文档助手" },
		{ slug: "travel", display_name: "行程助手" },
	] as AgentSummary[];
	const createSession = vi.fn(async ({ agentSlug }) => ({ session_id: `session-${agentSlug}` }));
	const client = { createSession } as unknown as KitClient;
	const snapshot = { tools: [] };
	const local = { controller: { getSnapshot: () => snapshot, subscribe: () => () => {} } };
	const props = { client, local, onCollaboration: vi.fn() } as unknown as ComponentProps<typeof SkydivePanel>;
	const node = document.body.appendChild(document.createElement("div"));
	const root = createRoot(node);
	let go!: NavigateFn;
	function Shell({ connected }: { connected: boolean }) {
		const { sessionId, navigate } = useRoute();
		go = navigate;
		const entry = useSkydiveEntry(sessionId, navigate, reload);
		return (
			<KitProvider client={client}>
				<SkySwitch agents={agents} enter={entry.enter} />
				{sessionId && connected && (
					<SkydivePanel
						{...props}
						key={sessionId}
						session={sessionId}
						agent="当前助手"
						openOnMount={!!entry.onOpened}
						onOpened={entry.onOpened}
					/>
				)}
			</KitProvider>
		);
	}
	async function choose(name: string) {
		const button = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
			(b) => b.textContent === name,
		);
		expect(button).toBeDefined();
		await act(async () => button!.click());
	}
	try {
		window.history.replaceState(null, "", "/");
		await act(async () => root.render(<Shell connected={false} />));
		await act(async () => {
			for (const notify of listeners) notify({ session: "", kind: "open" });
		});
		await choose("文档助手");
		expect(window.location.pathname).toBe("/chat/writer/session-writer");
		expect(reload).toHaveBeenCalledOnce();
		expect(skydive).not.toHaveBeenCalled();
		await act(async () => root.render(<Shell connected />));
		expect(node.textContent).toContain(zh.sky.voice);
		await act(async () => node.querySelector<HTMLButtonElement>(`button[aria-label="${zh.sky.switch}"]`)!.click());
		await choose("行程助手");
		expect(window.location.pathname).toBe("/chat/travel/session-travel");
		expect(reload).toHaveBeenCalledTimes(2);
		expect(node.textContent).toContain(zh.sky.voice);
		await act(async () => go({ view: "chat", agent: "writer", session: "session-writer" }));
		expect(node.textContent).not.toContain(zh.sky.voice);
		await act(async () => go({ view: "chat", agent: "travel", session: "session-travel" }));
		expect(node.textContent).not.toContain(zh.sky.voice);
		expect(createSession).toHaveBeenCalledTimes(2);
	} finally {
		await act(async () => root.unmount());
		node.remove();
		window.history.replaceState(null, "", path);
		window.kitDesktop = previous;
	}
});
