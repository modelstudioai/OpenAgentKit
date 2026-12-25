// @vitest-environment jsdom
import { skillInputMarkerRanges } from "@openagentkit/sdk/protocol";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { atomicBackspace, Sender, serializeEditable } from "./index.ts";

// jsdom 未实现 ResizeObserver：Sender 流光边框量宽依赖，补空桩避免挂载 effect 抛错。
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};

describe("Sender（Vue）", () => {
	it("atomicBackspace 删除完整技能标记与尾随空格", () => {
		const value = "/review 帮我看下";
		const markers = skillInputMarkerRanges(value, ["review"]);
		expect(atomicBackspace(value, 4, 4, markers)).toEqual({ value: "帮我看下", caret: 0 });
	});

	it("渲染 chip 并能序列化回原文", async () => {
		const wrapper = mount(Sender, {
			props: { defaultValue: "/review 帮我看下", skills: [{ name: "review" }] },
			attachTo: document.body,
		});
		await nextTick();
		expect(wrapper.find("[data-skill='review']").exists()).toBe(true);
		const input = wrapper.find("[role='textbox']").element as HTMLElement;
		expect(serializeEditable(input)).toBe("/review 帮我看下");
		wrapper.unmount();
	});

	it("MCP 标记渲染成 data-mcp chip，与技能 chip 共存，往返序列化一致", async () => {
		const wrapper = mount(Sender, {
			props: {
				defaultValue: "用 /review 查 @高德地图 ",
				skills: [{ name: "review" }],
				mcpServers: [{ name: "高德地图" }],
			},
			attachTo: document.body,
		});
		await nextTick();
		expect(wrapper.find("[data-mcp='高德地图']").exists()).toBe(true);
		expect(wrapper.find("[data-skill='review']").exists()).toBe(true);
		const input = wrapper.find("[role='textbox']").element as HTMLElement;
		expect(serializeEditable(input)).toBe("用 /review 查 @高德地图 ");
		wrapper.unmount();
	});

	it("提交时派生技能名单", async () => {
		const wrapper = mount(Sender, {
			props: { defaultValue: "/review 帮我看看", skills: [{ name: "review" }] },
		});
		await nextTick();
		await wrapper.find("form").trigger("submit");
		expect(wrapper.emitted("submit")?.[0]).toEqual(["/review 帮我看看", ["review"]]);
	});

	it("结构化占位（数组）：overlay 渲染文本 + tag 芯片，data-placeholder 不设置；有草稿时隐藏", async () => {
		const wrapper = mount(Sender, {
			props: { placeholder: ["描述任务，输入 ", { tag: "/" }, " 或 ", { tag: "@" }] },
		});
		await nextTick();
		expect(wrapper.text()).toContain("描述任务，输入");
		expect(wrapper.find("form").html()).toContain("mx-[3px] inline-flex h-[22px]");
		expect(wrapper.find("[data-placeholder]").exists()).toBe(false);
		wrapper.unmount();
		const draft = mount(Sender, {
			props: { defaultValue: "草稿", placeholder: ["描述任务，输入 ", { tag: "/" }] },
		});
		await nextTick();
		expect(draft.find("form").html()).not.toContain("mx-[3px]");
		draft.unmount();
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

	it("等待澄清时保留多行草稿，回车不发送且仍可停止", async () => {
		const draft = "第一行\n第二行";
		const wrapper = mount(Sender, {
			props: { variant: "workspace", defaultValue: draft, loading: true, submitDisabled: true },
		});
		const editor = wrapper.get<HTMLElement>('[role="textbox"]');
		expect(wrapper.get("button").text()).toContain("停止");
		await editor.trigger("keydown", { key: "Enter" });
		await wrapper.get("button").trigger("click");
		expect(wrapper.emitted("submit")).toBeUndefined();
		expect(wrapper.emitted("cancel")).toHaveLength(1);
		expect(serializeEditable(editor.element)).toBe(draft);
		wrapper.unmount();
	});

	it("Enter 提交、空草稿不提交", async () => {
		const wrapper = mount(Sender, { props: { defaultValue: "hello" } });
		await nextTick();
		await wrapper.find("[role='textbox']").trigger("keydown", { key: "Enter" });
		expect(wrapper.emitted("submit")?.length).toBe(1);

		const empty = mount(Sender);
		await nextTick();
		await empty.find("form").trigger("submit");
		expect(empty.emitted("submit")).toBeUndefined();
	});
});
