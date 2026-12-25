// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionList } from "./index.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let groupTop: number;
let resize: () => void;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["requestAnimationFrame"] });
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(callback: () => void) {
				resize = callback;
			}
			observe() {}
			disconnect() {}
		},
	);
	host = document.createElement("div");
	host.dataset.sessionScroll = "";
	document.body.append(host);
	root = createRoot(host);
	// jsdom 无布局。模拟 180px 滚动区与 36px 行距，分组以外还有其它内容。
	groupTop = 72;
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(180);
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		if (this.tagName === "NAV") return new DOMRect(0, groupTop - host.scrollTop, 176, 180);
		return new DOMRect(0, 0, 176, this.hasAttribute("data-session-row") ? 36 : 180);
	});
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function render(count: number, activeId: string | null, editingId?: string) {
	const sessions = Array.from({ length: count }, (_, i) => ({
		session_id: `s${i}`,
		agent_slug: "agent",
		title: `会话 ${i}`,
		created_at: "2026-12-24T00:00:00Z",
	}));
	act(() => {
		root.render(
			<SessionList
				variant="workspace"
				activeId={activeId}
				editingId={editingId}
				sessions={sessions}
				onSelect={() => {}}
			/>,
		);
	});
}

function scrollTo(viewport: HTMLElement, top: number) {
	act(() => {
		viewport.scrollTop = top;
		viewport.dispatchEvent(new Event("scroll"));
		vi.advanceTimersByTime(32);
	});
}

const row = (id: number) => host.querySelector(`[data-session-row="s${id}"]`);

it("共享目录滚动区：选中末页可定位，滚回历史后重复快照和追加分页不拉走阅读位置", () => {
	render(1000, "s985");
	expect(host.scrollTop).toBe(groupTop + 986 * 36 - 180);
	expect(host.querySelector("[aria-current]")?.textContent).toBe("会话 985");
	expect(host.querySelectorAll("[data-session-row]").length).toBeLessThan(30);
	const top = groupTop + 500 * 36;
	scrollTo(host, top);
	render(1000, "s985");
	render(1010, "s985");
	expect(host.scrollTop).toBe(top);
	expect(row(500)).not.toBeNull();
	expect(row(985)).not.toBeNull();
	expect(row(984)).toBeNull();
	expect(host.querySelectorAll("[data-session-row]").length).toBeLessThan(30);
	// 前一分组展开 20 行，本组可见窗口跟随偏移重算，无需额外滚动。
	groupTop += 20 * 36;
	act(() => {
		resize();
		vi.advanceTimersByTime(32);
	});
	expect(row(480)).not.toBeNull();
	expect(row(500)).toBeNull();
	render(1010, "s2");
	expect(host.scrollTop).toBe(groupTop + 2 * 36);
});

it("短列表迟到的选中行出现后才定位，手动离开后不重复定位", () => {
	render(5, "s7");
	expect(host.scrollTop).toBe(0);
	render(10, "s7");
	expect(host.scrollTop).toBe(groupTop + 8 * 36 - 180);
	scrollTo(host, 0);
	render(20, "s7");
	expect(host.scrollTop).toBe(0);
});

it("独立列表只滚动自身，编辑中的输入框滚出窗口后不丢失草稿", () => {
	delete host.dataset.sessionScroll;
	render(200, null);
	const list = host.querySelector("nav");
	if (!list) throw new Error("列表未挂载");
	scrollTo(list, 100 * 36);
	expect(row(100)).not.toBeNull();
	render(200, null, "s100");
	const input = host.querySelector("input");
	if (!input) throw new Error("重命名输入框未挂载");
	input.value = "未提交";
	scrollTo(list, 180 * 36);
	expect(row(180)).not.toBeNull();
	expect(row(130)).toBeNull();
	expect(host.querySelector("input")?.value).toBe("未提交");
	expect(host.scrollTop).toBe(0);
});

it("跨窗口滚动保留键盘焦点和操作触发器，结果缩减后保留可测量行", () => {
	render(1000, null);
	const button = row(2)?.querySelector("button");
	if (!button) throw new Error("会话入口未挂载");
	act(() => button.focus());
	scrollTo(host, groupTop + 800 * 36);
	expect(document.activeElement).toBe(button);
	expect(row(1)).not.toBeNull();
	expect(row(3)).not.toBeNull();
	expect(row(800)).not.toBeNull();
	expect(row(708)).toBeNull();
	const next = row(801)?.querySelector("button");
	if (!next) throw new Error("下一会话入口未挂载");
	act(() => {
		next.dispatchEvent(new Event("pointerdown", { bubbles: true }));
	});
	scrollTo(host, groupTop + 350 * 36);
	expect(row(801)?.querySelector("button")).toBe(next);
	render(60, null);
	expect(row(59)).not.toBeNull();
});
