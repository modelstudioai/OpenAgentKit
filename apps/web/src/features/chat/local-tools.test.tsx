// @vitest-environment jsdom
import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import i18n from "i18next";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import { expect, it, vi } from "vitest";
import zh from "../../i18n/locales/zh-CN/chat.ts";
import type { LocalWorkspace } from "../../lib/local-tools.ts";
import { LocalApproval, LocalToolsButton } from "./local-tools.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("会话允许需要再次确认，待办内容变化后不能沿用旧确认", async () => {
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh } } });
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	const decide = vi.fn();
	const call = {
		request_event_id: "event",
		session_thread_id: "thread",
		call_id: "call",
		name: "kit_local_write",
		arguments: { path: "note.md", content: "原文" },
	};
	let state: LocalToolsState = {
		connected: true,
		enabled: true,
		automatic: false,
		busy: false,
		awaitingConnection: false,
		workspace: "demo",
		ids: ["write"],
		tools: [],
		diagnostics: [],
		pending: call,
	};
	const workspace = { controller: { getSnapshot: () => state, decide } } as unknown as LocalWorkspace;
	const render = () =>
		act(() => root.render(<LocalApproval workspace={workspace} state={state} stop={async () => {}} />));
	const open = () =>
		act(() => host.querySelector<HTMLButtonElement>('[data-testid="local-tools-allow-session"]')!.click());
	const confirm = () =>
		Array.from(document.body.querySelectorAll("button")).find(
			(button) => !host.contains(button) && button.textContent === zh.localTools.allowSession,
		);
	try {
		await render();
		await open();
		expect(confirm()).toBeDefined();
		expect(decide).not.toHaveBeenCalled();
		state = { ...state, pending: { ...call, arguments: { ...call.arguments, content: "更新" } } };
		await render();
		expect(confirm()).toBeUndefined();
		expect(decide).not.toHaveBeenCalled();
		await open();
		await act(() => confirm()!.click());
		expect(decide.mock.calls).toEqual([["session", state.pending]]);
	} finally {
		await act(() => root.unmount());
		host.remove();
	}
});

it("启用后显示目录名和状态，等待时区分本轮可补连、需重发和已换绑暂停", async () => {
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh } } });
	const host = document.createElement("div");
	const root = createRoot(host);
	const folder = `项目-${"长".repeat(50)}`;
	let state: LocalToolsState = {
		connected: true,
		enabled: false,
		automatic: false,
		busy: false,
		awaitingConnection: false,
		workspace: `/Users/隐藏父目录/${folder}`,
		ids: [],
		tools: [],
		diagnostics: [],
	};
	const workspace = {
		controller: { getSnapshot: () => state, subscribe: () => () => {} },
	} as unknown as LocalWorkspace;
	const stop = vi.fn(async () => {});
	async function render(patch: Partial<LocalToolsState>) {
		state = { ...state, ...patch };
		await act(() =>
			root.render(
				<>
					<LocalToolsButton workspace={workspace} />
					{state.awaitingConnection && <LocalApproval workspace={workspace} state={state} stop={stop} />}
				</>,
			),
		);
		expect(host.innerHTML).not.toContain("隐藏父目录");
		return host.querySelector('[data-testid="local-tools-trigger"]')!;
	}
	try {
		expect((await render({})).textContent).not.toContain(folder);
		const permission = () => host.querySelector('[data-testid="local-permission-trigger"]');
		expect(permission()).toBeNull();
		const trigger = await render({ enabled: true });
		expect(permission()?.textContent).toContain("每次确认");
		expect(trigger.querySelector('[data-testid="local-tools-folder"]')?.textContent).toBe(folder);
		expect(trigger.getAttribute("aria-label")).toBe(`本地工具 · ${folder} · 已启用`);
		expect((await render({ automatic: true })).getAttribute("aria-label")).toBe(`本地工具 · ${folder} · 已启用`);
		expect((await render({ running: "kit_local_read" })).textContent).toContain("执行中");
		const direct = await render({
			running: undefined,
			enabled: false,
			automatic: false,
			awaitingConnection: true,
			waitingReason: "direct",
		});
		expect(permission()).toBeNull();
		expect(direct.getAttribute("aria-label")).toBe("本地工具 · 需重发");
		expect(host.textContent).toContain("文件和终端请求须在发送前授权");
		expect((await render({ waitingReason: "catalog" })).textContent).toContain("待授权");
		expect(host.textContent).toContain("启用后可继续本轮");
		expect((await render({ errorCode: "targetChanged", error: "paused" })).textContent).toContain("已暂停");
		expect(host.textContent).toContain("旧请求已暂停");
		expect(host.textContent).not.toContain("启用后可继续本轮");
	} finally {
		await act(() => root.unmount());
	}
});
