/** @vitest-environment jsdom */
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { atomicBackspace, renderValueInto, Sender, SenderScaleContext, serializeEditable } from "./index.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom 不实现 ResizeObserver：行高自适应（useAutoRows）的观察器在测试里以空实现替代。
class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= ResizeObserverStub;

const SKILLS = [
	{ name: "animate", description: "把界面变化做成顺滑过渡动画" },
	{ name: "frontend-design", description: "前端视觉与布局设计" },
];

const MCPS = [{ name: "高德地图", description: "地图与出行服务" }];

const skillNames = SKILLS.map((skill) => skill.name);
const mcpNames = MCPS.map((mcp) => mcp.name);

describe("atomicBackspace", () => {
	const markers = [{ name: "animate", start: 2, end: 10 }];

	it("光标在标记内或紧随其后时整体删除（含尾随分隔空格）", () => {
		expect(atomicBackspace("用 /animate 画", 8, 8, markers)).toEqual({ value: "用 画", caret: 2 });
		expect(atomicBackspace("用 /animate 画", 10, 10, markers)).toEqual({ value: "用 画", caret: 2 });
	});

	it("光标在分隔空格之后走原生退格", () => {
		expect(atomicBackspace("用 /animate 画", 11, 11, markers)).toBeNull();
	});

	it("选区与标记相交时扩展到完整标记", () => {
		expect(atomicBackspace("用 /animate 画", 4, 20, markers)).toEqual({ value: "用 画", caret: 2 });
	});

	it("无标记相交返回 null", () => {
		expect(atomicBackspace("普通文本", 2, 2, [])).toBeNull();
		expect(atomicBackspace("用 /animate 画", 1, 1, markers)).toBeNull();
	});
});

describe("草稿 ↔ 编辑区 DOM 投影", () => {
	it("标记渲染成 contenteditable=false 的 chip 节点（svg 图标 + 名称），往返序列化一致", () => {
		const root = document.createElement("div");
		const value = "用 /animate 和 /frontend-design 画";
		renderValueInto(root, value, skillNames, mcpNames);
		const chips = Array.from(root.querySelectorAll<HTMLElement>("[data-skill]"));
		expect(chips.map((chip) => chip.dataset.skill)).toEqual(["animate", "frontend-design"]);
		const chip = chips[0];
		expect(chip?.contentEditable).toBe("false");
		expect(chip?.querySelector("svg")).not.toBeNull();
		expect(chip?.textContent).toContain("animate");
		expect(serializeEditable(root)).toBe(value);
	});

	it("MCP 标记渲染成 data-mcp chip，与技能 chip 共存时按位置穿插，往返序列化一致", () => {
		const root = document.createElement("div");
		const value = "用 /animate 查 @高德地图 和 /frontend-design 再 @高德地图 ";
		renderValueInto(root, value, skillNames, mcpNames);
		expect(Array.from(root.querySelectorAll<HTMLElement>("[data-mcp]")).map((chip) => chip.dataset.mcp)).toEqual([
			"高德地图",
			"高德地图",
		]);
		expect(root.querySelectorAll("[data-skill]").length).toBe(2);
		const mcpChip = root.querySelector<HTMLElement>("[data-mcp]");
		expect(mcpChip?.contentEditable).toBe("false");
		expect(mcpChip?.querySelector("svg")).not.toBeNull();
		expect(serializeEditable(root)).toBe(value);
	});

	it("未知名与裸文本不渲染 chip，保持原样", () => {
		const root = document.createElement("div");
		renderValueInto(root, "写 /unknown 和 asd/animate 与 user@高德地图 啊", skillNames, mcpNames);
		expect(root.querySelector("[data-skill]")).toBeNull();
		expect(root.querySelector("[data-mcp]")).toBeNull();
		expect(serializeEditable(root)).toBe("写 /unknown 和 asd/animate 与 user@高德地图 啊");
	});

	it("空草稿渲染成真空 DOM（无占位 br）；br 节点还原为换行", () => {
		const empty = document.createElement("div");
		renderValueInto(empty, "", [], []);
		expect(empty.firstChild).toBeNull();
		expect(serializeEditable(empty)).toBe("");

		const multiline = document.createElement("div");
		multiline.append(
			document.createTextNode("第一行"),
			document.createElement("br"),
			document.createTextNode("第二行"),
		);
		expect(serializeEditable(multiline)).toBe("第一行\n第二行");
	});

	it("浏览器行块（Playwright fill / 原生回车）按行还原换行，空行不丢", () => {
		const root = document.createElement("div");
		const blank = () => {
			const line = document.createElement("div");
			line.append(document.createElement("br"));
			return line;
		};
		const line = (text: string) => {
			const block = document.createElement("div");
			block.textContent = text;
			return block;
		};
		root.append(
			document.createTextNode("第一行"),
			blank(),
			line("```javascript"),
			line('const answer = "x";'),
			line("```"),
			blank(),
			line("最后"),
		);
		expect(serializeEditable(root)).toBe('第一行\n\n```javascript\nconst answer = "x";\n```\n\n最后');
	});
});

describe("Sender 编辑区（contenteditable）", () => {
	// DOM 是编辑态的源、value 是投影：React 不渲染子节点，chip 由客户端同步 effect 落位。
	// 候选弹层已迁到 Suggestion，Sender 不再自行渲染技能列表。
	it("SSR 渲染空编辑区容器（contenteditable + placeholder），不含 chip 与弹层", () => {
		const html = renderToStaticMarkup(<Sender defaultValue="用 /animate 画" skills={SKILLS} />);
		expect(html).toContain('contentEditable="true"');
		expect(html).toContain("data-placeholder");
		expect(html).not.toContain("data-empty");
		expect(html).not.toContain("data-skill");
		expect(html).not.toContain("技能列表");
	});

	it("空草稿标记 data-empty；正文含标记也不渲染弹层", () => {
		const empty = renderToStaticMarkup(<Sender />);
		expect(empty).toContain('data-empty="true"');
		const draft = renderToStaticMarkup(<Sender defaultValue="/animate" skills={SKILLS} />);
		expect(draft).not.toContain("技能列表");
	});

	it("结构化占位（数组）：overlay 渲染文本 + tag 芯片，data-placeholder 不设置；有草稿时隐藏", () => {
		const html = renderToStaticMarkup(<Sender placeholder={["描述任务，输入 ", { tag: "/" }, " 或 ", { tag: "@" }]} />);
		expect(html).toContain("描述任务，输入");
		expect(html).toContain("mx-[3px] inline-flex h-[22px]");
		expect(html).not.toContain('data-placeholder="');
		const draft = renderToStaticMarkup(<Sender defaultValue="草稿" placeholder={["描述任务，输入 ", { tag: "/" }]} />);
		expect(draft).not.toContain("mx-[3px]");
	});
});

describe("Sender 缩放态（workspace 失焦紧凑，模型体验稿 scaleOnBlur）", () => {
	it("context 请求 + 空草稿未聚焦：收缩成紧凑单行（工具栏行折叠）", () => {
		const html = renderToStaticMarkup(
			<SenderScaleContext.Provider value={true}>
				<Sender variant="workspace" autoSize={{ minRows: 2, maxRows: 6 }} />
			</SenderScaleContext.Provider>,
		);
		expect(html).toContain("kit-sender-compact-height");
		expect(html).toContain("grid-rows-[0fr]");
	});

	it("缩放态内联前缀只渲染首个工具位，展开态工具栏行渲染全部", () => {
		const prefix = (
			<>
				<button type="button">添加</button>
				<button type="button">附件</button>
				<button type="button">知识</button>
			</>
		);
		const scaled = renderToStaticMarkup(
			<SenderScaleContext.Provider value={true}>
				<Sender variant="workspace" prefix={prefix} />
			</SenderScaleContext.Provider>,
		);
		expect(scaled).toContain("添加");
		expect(scaled).not.toContain("附件");
		expect(scaled).not.toContain("知识");
		const expanded = renderToStaticMarkup(<Sender variant="workspace" prefix={prefix} />);
		expect(expanded).toContain("附件");
		expect(expanded).toContain("知识");
		expect(expanded).toContain("flex-wrap");
	});

	it("缩放态不渲染 header（已选 tag/附件区），展开态正常渲染", () => {
		const header = <div>已选标签</div>;
		const scaled = renderToStaticMarkup(
			<SenderScaleContext.Provider value={true}>
				<Sender variant="workspace" header={header} />
			</SenderScaleContext.Provider>,
		);
		expect(scaled).not.toContain("已选标签");
		const expanded = renderToStaticMarkup(<Sender variant="workspace" header={header} />);
		expect(expanded).toContain("已选标签");
	});

	it("有草稿、请求关闭或 default 形态都保持展开态", () => {
		const withDraft = renderToStaticMarkup(
			<SenderScaleContext.Provider value={true}>
				<Sender variant="workspace" defaultValue="草稿内容" />
			</SenderScaleContext.Provider>,
		);
		expect(withDraft).toContain("min-h-[150px]");
		expect(withDraft).not.toContain("grid-rows-[0fr]");
		const off = renderToStaticMarkup(
			<SenderScaleContext.Provider value={true}>
				<Sender variant="workspace" scaleOnBlur={false} />
			</SenderScaleContext.Provider>,
		);
		expect(off).toContain("min-h-[150px]");
		const plain = renderToStaticMarkup(<Sender variant="default" />);
		expect(plain).not.toContain("kit-sender-compact-height");
	});

	it("等待澄清时保留多行草稿，回车不发送且仍可停止", async () => {
		const host = document.createElement("div");
		const root = createRoot(host);
		const stop = vi.fn();
		const send = vi.fn();
		const draft = "第一行\n第二行";
		try {
			await act(() =>
				root.render(
					<Sender variant="workspace" defaultValue={draft} loading submitDisabled onCancel={stop} onSubmit={send} />,
				),
			);
			const editor = host.querySelector<HTMLElement>('[role="textbox"]')!;
			const button = host.querySelector("button")!;
			expect(button.textContent).toContain("停止");
			await act(() => {
				editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
				button.click();
			});
			expect(send).not.toHaveBeenCalled();
			expect(stop).toHaveBeenCalledOnce();
			expect(serializeEditable(editor)).toBe(draft);
		} finally {
			await act(() => root.unmount());
		}
	});

	it("焦点进入工具栏 Portal 时保持展开，点击弹层输入框不抢焦，切出后仍能回缩", async () => {
		const host = document.createElement("div");
		const portal = document.createElement("div");
		const outside = document.createElement("button");
		document.body.append(host, portal, outside);
		const root = createRoot(host);
		try {
			const prefix = (
				<>
					<button type="button">添加</button>
					{createPortal(<input aria-label="连接码" />, portal)}
				</>
			);
			await act(() => root.render(<Sender variant="workspace" scaleOnBlur prefix={prefix} />));
			await act(() => host.querySelector("button")?.focus());
			expect(portal.children).toHaveLength(0);
			await act(() => host.querySelector<HTMLElement>('[role="textbox"]')?.focus());
			const field = portal.querySelector("input")!;
			await act(async () => {
				field.focus();
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(field.isConnected).toBe(true);
			await act(() => field.click());
			expect(document.activeElement).toBe(field);
			await act(async () => {
				outside.focus();
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(host.querySelector("form")?.className).toContain("kit-sender-compact-height");
			expect(portal.children).toHaveLength(0);
		} finally {
			await act(() => root.unmount());
			host.remove();
			portal.remove();
			outside.remove();
		}
	});

	it("工具栏 Portal 的表单提交不会连带发送聊天草稿", async () => {
		const host = document.createElement("div");
		const portal = document.createElement("div");
		document.body.append(host, portal);
		const root = createRoot(host);
		const send = vi.fn();
		try {
			const prefix = createPortal(<form onSubmit={(event) => event.preventDefault()} />, portal);
			await act(() => root.render(<Sender defaultValue="草稿" prefix={prefix} onSubmit={send} />));
			await act(() => portal.querySelector("form")?.requestSubmit());
			expect(send).not.toHaveBeenCalled();
			await act(() => host.querySelector("form")?.requestSubmit());
			expect(send).toHaveBeenCalledOnce();
		} finally {
			await act(() => root.unmount());
			host.remove();
			portal.remove();
		}
	});

	it("聚焦立即展开，失焦经宏任务延迟回缩（焦点落回表单内部不回缩）", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<SenderScaleContext.Provider value={true}>
						<Sender variant="workspace" />
					</SenderScaleContext.Provider>,
				);
			});
			const form = host.querySelector("form");
			const editor = host.querySelector("[role='textbox']");
			await act(async () => {
				editor?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
			});
			expect(form?.className).not.toContain("kit-sender-compact-height");
			// 同步检查当前任务，避免异步 act 自身让出事件循环后计时器已经执行。
			act(() => {
				editor?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
			});
			// 宏任务延迟窗口内仍展开（防闪烁）
			expect(form?.className).not.toContain("kit-sender-compact-height");
			// 焦点「落回」表单内部（activeElement 置为表单内节点）：不回缩
			Object.defineProperty(document, "activeElement", { value: editor, configurable: true });
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(form?.className).not.toContain("kit-sender-compact-height");
			// 焦点真的离开：回缩
			Object.defineProperty(document, "activeElement", { value: document.body, configurable: true });
			await act(async () => {
				editor?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(form?.className).toContain("kit-sender-compact-height");
		} finally {
			Reflect.deleteProperty(document, "activeElement");
			await act(async () => {
				root.unmount();
			});
			host.remove();
		}
	});
});
