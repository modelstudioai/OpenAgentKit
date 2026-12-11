// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ModelSelector } from "./index.tsx";

// jsdom 未实现 ResizeObserver：Radix Popper 量宽依赖，补空桩避免弹层 effect 抛错。
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(node: ReactNode) {
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	act(() => root?.render(node));
}

afterEach(() => {
	act(() => root?.unmount());
	container?.remove();
	root = null;
	container = null;
});

describe("ModelSelector 模型行", () => {
	it("description 传入时渲染第二行说明，未传保持单行", () => {
		render(
			<ModelSelector
				open
				value="qwen-max"
				onChange={() => {}}
				modes={[]}
				models={[
					{ id: "qwen-max", name: "Qwen-Max", description: "旗舰模型，擅长复杂推理" },
					{ id: "qwen-plus", name: "Qwen-Plus" },
				]}
			/>,
		);
		const text = document.body.textContent ?? "";
		expect(text).toContain("旗舰模型，擅长复杂推理");
		expect(text).toContain("Qwen-Plus");
	});

	it("选中模型行带 active 状态（aria-checked=true + infra 选中底色）", () => {
		render(
			<ModelSelector
				open
				value="qwen-max"
				onChange={() => {}}
				modes={[]}
				models={[
					{ id: "qwen-max", name: "Qwen-Max" },
					{ id: "qwen-plus", name: "Qwen-Plus" },
				]}
			/>,
		);
		const options = Array.from(document.querySelectorAll('[role="menuitemcheckbox"]')) as HTMLElement[];
		expect(options).toHaveLength(2);
		const active = options.find((item) => item.getAttribute("aria-checked") === "true");
		expect(active?.textContent).toContain("Qwen-Max");
		// 选中态对齐 infra（antd controlItemBgActive = #f0f7ff）
		expect(active?.style.backgroundColor.toLowerCase().replace(/\s/g, "")).toMatch(/^#f0f7ff$|^rgb\(240,247,255\)$/);
		const inactive = options.find((item) => item.getAttribute("aria-checked") === "false");
		expect(inactive?.textContent).toContain("Qwen-Plus");
		expect(inactive?.style.backgroundColor).toBe("");
	});

	it("传了描述的行 hover 出 tooltip 展示全文", () => {
		render(
			<ModelSelector
				open
				value="qwen-plus"
				onChange={() => {}}
				modes={[]}
				models={[{ id: "qwen-max", name: "Qwen-Max", description: "旗舰模型，擅长复杂推理" }]}
			/>,
		);
		const description = Array.from(document.querySelectorAll("span")).find(
			(el) => el.children.length === 0 && el.textContent === "旗舰模型，擅长复杂推理",
		);
		expect(description).toBeDefined();
		act(() => {
			description?.parentElement?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
		});
		const tip = document.querySelector('[role="tooltip"]');
		expect(tip?.textContent).toContain("旗舰模型，擅长复杂推理");
	});
});
