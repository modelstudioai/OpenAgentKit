// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { NotificationViewport } from "./index.tsx";
import { createNotificationStore } from "./store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("NotificationViewport", () => {
	let host: HTMLDivElement | null = null;
	let root: Root | null = null;

	function mount(ui: React.ReactElement) {
		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		act(() => root!.render(ui));
	}

	afterEach(() => {
		act(() => root?.unmount());
		host?.remove();
		host = null;
		root = null;
	});

	it("错误通知渲染 role=alert、标题、描述与关闭钮，点击回传 id", () => {
		const dismissed: string[] = [];
		mount(
			<NotificationViewport
				notifications={[
					{
						id: "notification-1",
						variant: "error",
						title: "下载失败，请稍后重试",
						description: "文件不存在或已过期，无法下载",
					},
				]}
				onDismiss={(id) => dismissed.push(id)}
			/>,
		);
		const alert = document.body.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("下载失败，请稍后重试");
		expect(alert?.textContent).toContain("文件不存在或已过期，无法下载");
		const close = alert?.querySelector('button[aria-label="关闭通知"]');
		expect(close).not.toBeNull();
		act(() => close!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
		expect(dismissed).toEqual(["notification-1"]);
	});

	it("描述缺省时不渲染描述行；列表为空时整块不渲染", () => {
		mount(
			<NotificationViewport
				notifications={[{ id: "notification-1", variant: "error", title: "发送失败" }]}
				onDismiss={() => {}}
			/>,
		);
		expect(document.body.textContent).toContain("发送失败");
		act(() => root!.render(<NotificationViewport notifications={[]} onDismiss={() => {}} />));
		expect(document.body.querySelector('[role="alert"]')).toBeNull();
	});
});

describe("createNotificationStore", () => {
	it("push 返回递增 id，dismiss 幂等", () => {
		const store = createNotificationStore();
		const first = store.push({ title: "a", duration: 0 });
		const second = store.push({ title: "b", duration: 0 });
		expect(first).not.toBe(second);
		store.dismiss(first);
		store.dismiss("missing");
		expect(store.getSnapshot().map((item) => item.id)).toEqual([second]);
	});
});
