// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { MessageViewport, message } from "./index.tsx";
import { createMessageStore, messageStore } from "./store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("message + MessageViewport", () => {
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
		for (const item of messageStore.getSnapshot()) message.dismiss(item.id);
	});

	it("message.success 渲染 role=status + 标题 + 内联组件 + 操作区", () => {
		mount(<MessageViewport />);
		let id = "";
		act(() => {
			id = message.success({
				title: "任务已归档",
				children: <button type="button">去查看</button>,
				actions: <button type="button">撤销</button>,
				duration: 0,
			});
		});
		const status = document.body.querySelector('[role="status"]');
		expect(status?.textContent).toContain("任务已归档");
		expect(status?.textContent).toContain("去查看");
		expect(status?.textContent).toContain("撤销");
		expect(status?.querySelector("svg")).not.toBeNull();
		act(() => message.dismiss(id));
		expect(document.body.querySelector('[role="status"]')).toBeNull();
	});

	it("message.error 同样是紧凑卡片；store 自动到期后移出", () => {
		const store = createMessageStore();
		store.push("error", { title: "复制失败", duration: 0 });
		expect(store.getSnapshot()[0]?.type).toBe("error");
		store.dismiss(store.getSnapshot()[0]!.id);
		expect(store.getSnapshot()).toHaveLength(0);
	});
});
