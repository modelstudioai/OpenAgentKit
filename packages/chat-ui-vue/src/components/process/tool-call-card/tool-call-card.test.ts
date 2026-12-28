// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";
import { KitLocaleProvider } from "../../kit-i18n/index.ts";
import { ExecutionGroup } from "../execution-group/index.ts";
import { ToolCallCard, type ToolPart } from "./index.ts";

const part: ToolPart = {
	type: "tool",
	id: "step",
	toolId: "call",
	name: "kit_local_call",
	input: JSON.stringify({ name: "kit_local_read", arguments: { path: "docs/note.md" } }),
	status: "done",
	output: { ok: true },
};

describe("工具详情（Vue）", () => {
	it("折叠时保留可读原文，首次展开再高亮，同一调用的后续结果保留手动开合", async () => {
		const wrapper = mount(ToolCallCard, { props: { part } });
		const step = wrapper.get("details");
		const details = step.element as HTMLDetailsElement;
		const values = () => wrapper.findAll('code[data-language="json"]').map((code) => code.text());
		const pretty = (value: unknown) => JSON.stringify(value, null, 2);
		const expected = [pretty(JSON.parse(part.input as string)), pretty(part.output)];
		expect(values()).toEqual(expected);
		expect(wrapper.find("code span").exists()).toBe(false);
		details.open = true;
		await step.trigger("toggle");
		expect(values()).toEqual(expected);
		expect(wrapper.find("code span").exists()).toBe(true);
		await wrapper.setProps({ part: { ...part, output: "[1,2]" } });
		expect(details.open).toBe(true);
		expect(values()).toEqual([expected[0], pretty([1, 2])]);
		details.open = false;
		await step.trigger("toggle");
		const incomplete = '{"text":"<script>日志</script>';
		await wrapper.setProps({ part: { ...part, output: incomplete } });
		expect(details.open).toBe(false);
		expect(wrapper.findAll("pre").at(-1)?.text()).toBe(incomplete);
		expect(wrapper.find("script").exists()).toBe(false);
		wrapper.unmount();
	});

	it("本机调用保留真实工具可访问名，摘要动词跟随语言切换", async () => {
		const wrapper = mount(KitLocaleProvider, {
			props: { locale: "en" },
			slots: { default: () => h(ExecutionGroup, { parts: [part] }) },
		});
		expect(wrapper.get("details").attributes("aria-label")).toBe("Execution details");
		const step = wrapper.get("details details");
		expect(step.attributes("aria-label")).toBe("Tool call kit_local_call");
		expect(step.get("summary").text()).toContain("Read file");
		await wrapper.setProps({ locale: "zh-CN" });
		expect(step.attributes("aria-label")).toBe("工具调用 kit_local_call");
		expect(step.get("summary").text()).toContain("读取文件");
		expect(step.get("summary").text()).toContain("note.md");
		wrapper.unmount();
	});
});

it("同名文件的两端标识和中文动词一致", () => {
	const wrapper = mount(ExecutionGroup, {
		props: {
			parts: [
				{
					...part,
					id: "l",
					toolId: "l",
					name: "kit_local_read",
					toolSource: "local" as const,
					input: { path: "README.md" },
				},
				{
					...part,
					id: "c",
					toolId: "c",
					name: "read",
					toolSource: "cloud" as const,
					input: { file_path: "/mnt/session/uploads/README.md" },
				},
			],
		},
	});
	expect(wrapper.get("[data-source-summary]").text()).toBe("本机 · 云端");
	expect(wrapper.findAll("details details summary").map((row) => row.text())).toEqual([
		"本机读取文件README.md",
		"云端读取文件README.md",
	]);
	wrapper.unmount();
});
