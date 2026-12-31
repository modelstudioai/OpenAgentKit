// @vitest-environment jsdom

import type { ChatMessage } from "@openagentkit/sdk/messages";
import { act, createRef, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageList, type MessageListRef } from "./index.tsx";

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

/** 缩放态与 dock 补偿用例需要注入回调与命令式句柄。 */
type MountExtra = {
	onScaleOnBlurChange?: (scaleOnBlur: boolean) => void;
	ref?: Ref<MessageListRef>;
};

async function mount(messages: ChatMessage[], extra?: MountExtra): Promise<Root> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => {
		root.render(<MessageList ref={extra?.ref} messages={messages} onScaleOnBlurChange={extra?.onScaleOnBlurChange} />);
	});
	return root;
}

/** 挂载后固定视口几何并贴死一次：jsdom 挂载时 scrollHeight 为 0，状态机需先进入跟随态。 */
async function mountPinned(
	messages: ChatMessage[],
	extra?: MountExtra,
): Promise<{ root: Root; viewport: HTMLElement }> {
	const root = await mount(messages, extra);
	const viewport = pinViewportMetrics(2000, 800);
	await scroll(viewport, 2000);
	return { root, viewport };
}

/** 重渲染用例：ref 与回调 prop 必须原样带上，React 19 对 prop 消失的 ref 会置空（detach）。 */
async function update(root: Root, messages: ChatMessage[], extra?: MountExtra): Promise<void> {
	await act(async () => {
		root.render(<MessageList ref={extra?.ref} messages={messages} onScaleOnBlurChange={extra?.onScaleOnBlurChange} />);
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
		// 模拟构建产物缩短后的时间单位。
		viewport.style.setProperty("--kit-duration-scroll", ".4s");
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

describe("MessageList 缩放态与 dock 补偿（模型体验稿 scaleOnBlur）", () => {
	it("距底 ≥200px 请求缩放，100px 离底不触发；显式回底立即退出缩放态", async () => {
		const scaleEvents: boolean[] = [];
		const { viewport } = await mountPinned([message("a")], {
			onScaleOnBlurChange: (value) => scaleEvents.push(value),
		});
		// 挂载先发一次初始 false；100px 离底不达 200px 阈值
		await scroll(viewport, 1100);
		expect(scaleEvents).toEqual([false]);
		// 离底 300px：进入缩放态
		await scroll(viewport, 900);
		expect(scaleEvents).toEqual([false, true]);
		// 点回底：显式回底在缓动开始前就退出缩放态（弹出与滚动合成一段位移）
		await act(async () => {
			backButton()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(scaleEvents.at(-1)).toBe(false);
	});

	it("500ms 切换锁：贴底事件不直接反向切换；跟随恢复经 followBottom 退出缩放态", async () => {
		const scaleEvents: boolean[] = [];
		const { root, viewport } = await mountPinned([message("a")], {
			onScaleOnBlurChange: (value) => scaleEvents.push(value),
		});
		await scroll(viewport, 900);
		expect(scaleEvents).toEqual([false, true]);
		// 距底 10px 的贴底事件落在锁窗口内：滚动分支被锁拦住不直接反向切换；
		// 但跟随已恢复，layout effect followBottom 直接退出缩放态（显式贴底意图优先于锁）。
		await scroll(viewport, 1190);
		expect(scaleEvents).toEqual([false, true, false]);
		// 跟随中追加消息瞬时贴底，缩放态保持已退出
		await update(root, [message("a"), message("b")], {
			onScaleOnBlurChange: (value) => scaleEvents.push(value),
		});
		expect(viewport.scrollTop).toBe(2000);
		expect(scaleEvents).toEqual([false, true, false]);
	});

	it("dockResized：跟随中改跟底；离底按 delta 补偿，补偿 scroll 不切缩放态", async () => {
		vi.useFakeTimers({ toFake: ["requestAnimationFrame"] });
		const scaleEvents: boolean[] = [];
		const listRef = createRef<MessageListRef>();
		const extra = { onScaleOnBlurChange: (value: boolean) => scaleEvents.push(value), ref: listRef };
		const { root, viewport } = await mountPinned([message("a")], extra);
		await update(root, [message("a"), message("b")], extra);
		// 跟随中：dock 高度变化改为贴底，scrollTop 不动
		await act(async () => {
			listRef.current?.dockResized(-94);
		});
		expect(viewport.scrollTop).toBe(2000);
		// 离底 100px（不触发缩放）后 dock 变矮 94px：反向补偿保住阅读位置
		await scroll(viewport, 1100);
		await act(async () => {
			listRef.current?.dockResized(-94);
		});
		expect(viewport.scrollTop).toBe(1006);
		// 补偿引发的 scroll 不当作用户滚动：不切缩放态
		await act(async () => {
			viewport.dispatchEvent(new Event("scroll", { bubbles: true }));
		});
		expect(scaleEvents).toEqual([false]);
		// 补偿标记经 rAF 清除后，真实用户滚动照常进缩放态
		await act(async () => {
			vi.advanceTimersByTime(16);
		});
		await scroll(viewport, 800);
		expect(scaleEvents).toEqual([false, true]);
	});
});

it("折叠的工具保留 JSON 原文，首次展开才创建高亮节点，追加结果不重置展开状态", async () => {
	const snapshot = (output: string): ChatMessage => ({
		...message("answer"),
		status: "streaming",
		parts: [{ type: "tool", id: "step", toolId: "read", name: "read_file", status: "done", output }],
	});
	const root = await mount([snapshot('{"rows":1}')]);
	const step = document.querySelector<HTMLDetailsElement>("details details");
	if (!step) throw new Error("missing tool step");
	expect(step.querySelector("code")?.textContent).toBe('{\n  "rows": 1\n}');
	expect(step.querySelector("code span")).toBeNull();
	await act(async () => {
		step.open = true;
		step.dispatchEvent(new Event("toggle"));
	});
	expect(step.querySelector("code span")).not.toBeNull();
	await update(root, [snapshot('{"rows":2}')]);
	expect(step.open).toBe(true);
	expect(step.querySelector("code")?.textContent).toBe('{\n  "rows": 2\n}');
});

it("离开底部后显式定位到长审批区开头，不触发审批", async () => {
	const ref = createRef<MessageListRef>();
	const { root, viewport } = await mountPinned([message("a")], { ref });
	const approve = vi.fn();
	await act(async () =>
		root.render(
			<MessageList
				ref={ref}
				messages={[message("a")]}
				approvals={
					<button type="button" onClick={approve}>
						同意
					</button>
				}
			/>,
		),
	);
	await scroll(viewport, 50);
	const target = viewport.querySelector<HTMLElement>('[tabindex="-1"]')!;
	vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ top: 600 } as DOMRect);
	await act(async () => ref.current?.scrollToApprovals());
	expect(viewport.scrollTop).toBe(634);
	expect(document.activeElement).toBe(target);
	expect(approve).not.toHaveBeenCalled();
});

it("翻页与尾部增量合并时只补偿前置消息高度", async () => {
	const { root, viewport } = await mountPinned([message("b"), message("c")]);
	await scroll(viewport, 400);
	const rect = HTMLElement.prototype.getBoundingClientRect;
	const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		const isAnchor = this.parentElement === viewport.firstElementChild && this.textContent?.includes("消息正文 b");
		return { ...rect.call(this), top: isAnchor ? 160 : 0 } as DOMRect;
	});
	// 同一轮提交新增顶部 160px、底部 300px。
	Object.defineProperty(viewport, "scrollHeight", { value: 2460, configurable: true });
	await update(root, [message("a"), message("b"), message("c"), message("d")]);
	spy.mockRestore();
	expect(viewport.scrollTop).toBe(560);
});

it("从 24 增长到 25 条时，已占据真实高度的历史行不重复补偿", async () => {
	const callbacks = new Set<() => void>();
	class Sizes {
		rows = new Set<HTMLElement>();
		constructor(notify: ResizeObserverCallback) {
			callbacks.add(() =>
				notify(
					[...this.rows].map((target) => ({ target }) as unknown as ResizeObserverEntry),
					this as unknown as ResizeObserver,
				),
			);
		}
		observe(el: HTMLElement) {
			this.rows.add(el);
		}
		unobserve(el: HTMLElement) {
			this.rows.delete(el);
		}
		disconnect() {
			this.rows.clear();
		}
	}
	vi.stubGlobal("ResizeObserver", Sizes);
	const size = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
	const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
		this: HTMLElement,
	) {
		const top = Number(this.dataset.kitVirtualId ?? 8) * 100 - 800;
		return { top, bottom: top + 100 } as DOMRect;
	});
	try {
		const items = Array.from({ length: 24 }, (_, i) => message(String(i)));
		const { root, viewport } = await mountPinned(items);
		await scroll(viewport, 800);
		await update(root, [...items, message("24")]);
		await act(async () => {
			for (const notify of callbacks) notify();
		});
		expect(viewport.scrollTop).toBe(800);
	} finally {
		size.mockRestore();
		rect.mockRestore();
		vi.unstubAllGlobals();
	}
});
