// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PromptDialog } from "./index.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
async function mount(overrides: Partial<Parameters<typeof PromptDialog>[0]> = {}) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	const props = {
		title: "重命名任务",
		initialValue: "创建百炼设计问答技能",
		onConfirm: vi.fn(),
		onCancel: vi.fn(),
		...overrides,
	};
	await act(async () => {
		root.render(<PromptDialog {...props} />);
	});
	return props;
}
afterEach(async () => {
	await act(async () => {
		while (roots.length) roots.pop()?.unmount();
	});
	document.body.innerHTML = "";
});

const dialog = () => document.querySelector<HTMLElement>('[data-testid="prompt-dialog"]');
const input = () => document.querySelector<HTMLInputElement>('[data-testid="prompt-dialog-input"]');
const confirmButton = () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "保存");

// React 受控 input：直接改 DOM value 不经过 value tracker，需用原型 setter 赋值再派发 input 事件。
async function type(value: string) {
	const field = input();
	if (!field) return;
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
	await act(async () => {
		setter?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

describe("PromptDialog（React）", () => {
	// 弹窗结构：标题 + 预填输入挂载即聚焦全选；卡片嵌在 z-50 遮罩内部（同 SessionSearchDialog 事故约束）。
	it("渲染标题与预填输入，挂载聚焦并全选", async () => {
		await mount();
		expect(dialog()).not.toBeNull();
		expect(dialog()?.parentElement?.className).toContain("z-50");
		expect(document.body.textContent).toContain("重命名任务");
		const field = input();
		expect(field?.value).toBe("创建百炼设计问答技能");
		expect(field).toBe(document.activeElement);
		expect(field?.selectionStart).toBe(0);
		expect(field?.selectionEnd).toBe(field?.value.length);
	});

	// 回归：ref 回调必须固定身份——内联函数 ref 每次重渲染都会 detach/reattach，select() 在每次
	// 输入后重新全选，下一个字符整体替换选区（输入框吞字）。
	it("输入后不重新全选（select 仅挂载时调用一次）", async () => {
		const selectSpy = vi.spyOn(HTMLInputElement.prototype, "select");
		await mount();
		expect(selectSpy).toHaveBeenCalledTimes(1);
		await type("创建百炼设计问答技能x");
		expect(selectSpy).toHaveBeenCalledTimes(1);
		selectSpy.mockRestore();
	});

	// 提交约定：去空白回传；清空或同值视为未变更，确认禁用且 Enter 不触发。
	it("改文字后 Enter 或点击保存回传去空白值", async () => {
		const props = await mount();
		await type("  新标题 ");
		await act(async () => {
			input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(props.onConfirm).toHaveBeenCalledWith("新标题");
	});

	it("点击保存同样回传去空白值", async () => {
		const props = await mount();
		await type("新标题");
		await act(async () => {
			confirmButton()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(props.onConfirm).toHaveBeenCalledWith("新标题");
	});

	it("清空或同值时保存不可用，Enter 不提交", async () => {
		const props = await mount();
		await type("   ");
		await act(async () => {
			input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		});
		expect(props.onConfirm).not.toHaveBeenCalled();
		expect(confirmButton()?.disabled).toBe(true);
		await type("创建百炼设计问答技能");
		expect(confirmButton()?.disabled).toBe(true);
	});

	it("Escape 触发取消", async () => {
		const props = await mount();
		await act(async () => {
			input()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		expect(props.onCancel).toHaveBeenCalled();
	});
});
