// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MessageAnchorRail } from "./index.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("长对话仅挂当前窗口，滚动和键盘跨窗后仍跳转到原始回合", async () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	const select = vi.fn();
	const items = Array.from({ length: 5000 }, (_, i) => ({ id: `turn-${i}`, label: "重复的标题" }));
	vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 20, 12));
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(360);
	try {
		await act(() => root.render(<MessageAnchorRail items={items} activeIndex={4999} onSelect={select} />));
		const last = host.querySelector<HTMLButtonElement>('[aria-current="true"]')!;
		expect(last.ariaLabel).toContain("第 5000 回合");
		expect(host.querySelectorAll("button").length).toBeLessThan(50);
		const list = host.querySelector<HTMLElement>("nav > div")!;
		await act(() => {
			last.focus();
			list.scrollTop = 12 * 2500;
			list.dispatchEvent(new Event("scroll"));
		});
		expect(document.activeElement).toBe(last);
		await act(() => host.querySelector<HTMLButtonElement>('[data-turn="2500"]')?.click());
		expect(select).toHaveBeenCalledWith(2500);
		for (const [key, index] of [
			["Home", 0],
			["ArrowDown", 1],
			["End", 4999],
		] as const) {
			await act(() => {
				document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
			});
			expect(document.activeElement?.getAttribute("data-turn")).toBe(String(index));
		}
	} finally {
		await act(() => root.unmount());
		host.remove();
		vi.restoreAllMocks();
	}
});
