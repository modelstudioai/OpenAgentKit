// @vitest-environment jsdom

import type { ChatMessage } from "@openagentkit/sdk/messages";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "./index.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function message(id: string): ChatMessage {
	return {
		id,
		role: "assistant",
		status: "done",
		parts: [{ type: "text", text: `消息正文 ${id}` }],
	};
}

/** jsdom 不实现布局：固定 scrollHeight/clientHeight，scrollTop 可写可读。 */
function pinViewportMetrics(scrollHeight: number, clientHeight: number): HTMLElement {
	const viewport = document.querySelector<HTMLElement>("section[aria-label='消息列表']");
	if (!viewport) throw new Error("viewport section not found");
	Object.defineProperty(viewport, "scrollHeight", { value: scrollHeight, configurable: true });
	Object.defineProperty(viewport, "clientHeight", { value: clientHeight, configurable: true });
	return viewport;
}

async function mount(messages: ChatMessage[]): Promise<Root> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => {
		root.render(<MessageList messages={messages} />);
	});
	return root;
}

/** 挂载后固定视口几何并贴死一次：jsdom 挂载时 scrollHeight 为 0，状态机需先进入跟随态。 */
async function mountPinned(messages: ChatMessage[]): Promise<{ root: Root; viewport: HTMLElement }> {
	const root = await mount(messages);
	const viewport = pinViewportMetrics(2000, 800);
	await scroll(viewport, 2000);
	return { root, viewport };
}

async function update(root: Root, messages: ChatMessage[]): Promise<void> {
	await act(async () => {
		root.render(<MessageList messages={messages} />);
	});
}

/** scrollTop 赋值后手动派发 scroll（jsdom 不派发），act 内 flush 按钮显隐等 state 更新。 */
async function scroll(viewport: HTMLElement, scrollTop: number): Promise<void> {
	await act(async () => {
		viewport.scrollTop = scrollTop;
		viewport.dispatchEvent(new Event("scroll", { bubbles: true }));
	});
}

const backButton = () => document.querySelector<HTMLButtonElement>("button[aria-label='回到底部']");

const buttonHidden = () => (backButton()?.className ?? "").includes("invisible");

afterEach(async () => {
	await act(async () => {
		let root = roots.pop();
		while (root) {
			root.unmount();
			root = roots.pop();
		}
	});
	document.body.textContent = "";
	vi.useRealTimers();
});

describe("MessageList 贴底状态机（模型体验稿交互）", () => {
	it("距底超过 20px 显示回底按钮，容差内隐藏", async () => {
		const { root, viewport } = await mountPinned([message("a")]);
		await update(root, [message("a"), message("b")]);
		// 跟随态下追加消息瞬时贴底，按钮隐藏
		expect(viewport.scrollTop).toBe(2000);
		expect(buttonHidden()).toBe(true);
		// 容差内（距底 5px）仍算贴底，按钮不出现
		await scroll(viewport, 1195);
		expect(buttonHidden()).toBe(true);
		// 距底 25px：显示按钮
		await scroll(viewport, 1175);
		expect(buttonHidden()).toBe(false);
		// 回到容差内：按钮隐藏
		await scroll(viewport, 1196);
		expect(buttonHidden()).toBe(true);
	});

	it("容差内上滑即断开跟随，断跟后流式追加不拽底；贴死后恢复跟随", async () => {
		const { root, viewport } = await mountPinned([message("a"), message("b"), message("c")]);
		await update(root, [message("a"), message("b"), message("c"), message("d")]);
		expect(viewport.scrollTop).toBe(2000);
		// 距底 5px 的触控板回弹（scrollTop 小于自动贴底值）：断跟随
		await scroll(viewport, 1195);
		await update(root, [message("a"), message("b"), message("c"), message("d"), message("e")]);
		expect(viewport.scrollTop).toBe(1195);
		// 滚回距底 2px 以内（贴死）：恢复跟随
		await scroll(viewport, 1198);
		await update(root, [message("a"), message("b"), message("c"), message("d"), message("e"), message("f")]);
		expect(viewport.scrollTop).toBe(2000);
	});

	it("回底按钮走 400ms 缓动贴死，期间流式追加不抢滚动", async () => {
		vi.useFakeTimers({ toFake: ["requestAnimationFrame"] });
		const { root, viewport } = await mountPinned([message("a"), message("b"), message("c")]);
		await update(root, [message("a"), message("b"), message("c"), message("d")]);
		// 先上滑断跟随，按钮显示
		await scroll(viewport, 1000);
		expect(buttonHidden()).toBe(false);
		// 点击回底：进入缓动
		await act(async () => {
			backButton()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		await act(async () => {
			vi.advanceTimersByTime(48);
		});
		const midway = viewport.scrollTop;
		// 缓动中途：已离开起点、尚未贴死
		expect(midway).toBeGreaterThan(1000);
		expect(midway).toBeLessThan(2000);
		// 缓动期间追加消息：瞬时贴底被抑制，滚动仍由缓动帧驱动
		await update(root, [message("a"), message("b"), message("c"), message("d"), message("e")]);
		expect(viewport.scrollTop).toBe(midway);
		// 推进超过 400ms：贴死并收起按钮
		await act(async () => {
			vi.advanceTimersByTime(640);
		});
		expect(viewport.scrollTop).toBe(2000);
		expect(buttonHidden()).toBe(true);
	});
});
