import type { ChatMessage } from "@openagentkit/sdk/messages";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref, shallowRef } from "vue";
import { deriveAnchorTurns, MessageAnchorRail, useAnchorRailSync } from "./index.ts";

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

const user = (id: string, text: string): ChatMessage => ({
	id,
	role: "user",
	status: "done",
	parts: [{ type: "text", text }],
});
const assistant = (id: string, text: string): ChatMessage => ({
	id,
	role: "assistant",
	status: "done",
	parts: [{ type: "text", text }],
});

describe("锚点回合推导", () => {
	it("每条用户消息一个回合，摘要取助手回复", () => {
		const turns = deriveAnchorTurns([
			user("u1", "第一问"),
			assistant("a1", "第一答"),
			user("u2", "第二问"),
			assistant("a2", "第二答"),
		]);
		expect(turns.map((turn) => turn.label)).toEqual(["第一问", "第二问"]);
		expect(turns.map((turn) => turn.id)).toEqual(["u1", "u2"]);
		expect(turns[0]?.summary).toBe("第一答");
		expect(turns[1]?.messageIndex).toBe(2);
	});

	it("纯附件回合回退为附件消息", () => {
		const turns = deriveAnchorTurns([
			{ id: "u1", role: "user", status: "done", parts: [{ type: "attachment", file: { file_id: "f1" } }] },
		]);
		expect(turns[0]?.label).toBe("附件消息");
	});
});

describe("回合锚点窗口", () => {
	it("五千个回合按实测高度分窗，独立滚动时不被同一回合的刷新拉回，保持焦点和真实下标", async () => {
		const items = Array.from({ length: 5000 }, (_, index) => ({ id: `u${index}`, label: "相同标题" }));
		const onSelect = vi.fn();
		const wrapper = mount(MessageAnchorRail, {
			attachTo: document.body,
			props: { items, activeIndexes: [4999], onSelect },
		});
		expect(wrapper.findAll("button").length).toBeLessThanOrEqual(60);
		const rail = wrapper.get("nav > div");
		let height = 130;
		Object.defineProperty(rail.element, "clientHeight", { get: () => height });
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(13);
		window.dispatchEvent(new Event("resize"));
		await nextTick();
		expect(rail.element.scrollTop).toBe(5000 * 13 - height);
		expect(wrapper.get('[aria-current="true"]').attributes("data-turn")).toBe("4999");
		const last = wrapper.get('[data-turn="4999"]');
		(last.element as HTMLButtonElement).focus();
		rail.element.scrollTop = 2500 * 13;
		await rail.trigger("scroll");
		await wrapper.setProps({ activeIndexes: [4999], items: [...items] });
		expect(rail.element.scrollTop).toBe(2500 * 13);
		expect(document.activeElement).toBe(last.element);
		expect(wrapper.findAll("button").length).toBeLessThanOrEqual(10 + 2 * 6 + 1);
		await wrapper.get('[data-turn="2500"]').trigger("click");
		expect(onSelect).toHaveBeenCalledWith(2500);
		await last.trigger("keydown", { key: "Home" });
		await nextTick();
		expect(document.activeElement?.getAttribute("data-turn")).toBe("0");
		await wrapper.get('[data-turn="0"]').trigger("keydown", { key: "ArrowDown" });
		await nextTick();
		expect(document.activeElement?.getAttribute("data-turn")).toBe("1");
		await wrapper.get('[data-turn="1"]').trigger("keydown", { key: "End" });
		await nextTick();
		expect(document.activeElement?.getAttribute("data-turn")).toBe("4999");
		height = 52;
		window.dispatchEvent(new Event("resize"));
		await nextTick();
		expect(rail.element.scrollTop).toBe(5000 * 13 - height);
		await wrapper.setProps({ activeIndexes: [1, 2] });
		expect(wrapper.findAll('[aria-current="true"]').map((button) => button.attributes("data-turn"))).toEqual([
			"1",
			"2",
		]);
	});

	it("虚拟消息按起点定位高亮区间，跨回合和贴底都正确", async () => {
		const element = document.createElement("section");
		Object.defineProperties(element, { clientHeight: { value: 250 }, scrollHeight: { value: 1_000_000 } });
		const offsets = Array.from({ length: 10001 }, (_, index) => index * 100);
		const turns = Array.from({ length: 5000 }, (_, index) => ({ messageIndex: 2 * index, label: "问题" }));
		const scope = effectScope();
		try {
			element.scrollTop = 500_000;
			const active = scope.run(() =>
				useAnchorRailSync(shallowRef(element), ref(null), shallowRef(turns), ref(true), shallowRef(offsets)),
			)!;
			await new Promise(requestAnimationFrame);
			expect(active.activeIndexes.value).toEqual([2500, 2501]);
			element.scrollTop = 999_750;
			element.dispatchEvent(new Event("scroll"));
			await new Promise(requestAnimationFrame);
			expect(active.activeIndexes.value).toEqual([4999]);
		} finally {
			scope.stop();
		}
	});
});
