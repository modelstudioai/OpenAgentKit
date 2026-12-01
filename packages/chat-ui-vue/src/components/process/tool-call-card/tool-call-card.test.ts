import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";
import { ToolCallCard } from "./index.ts";

it("展示新增文件、差异截断及无差异的旧版本摘要", async () => {
	const path = "sample.txt",
		revision = "a".repeat(64);
	const base = { type: "tool", toolId: "c", name: "local_write", status: "done" } as const;
	const wrapper = mount(ToolCallCard, {
		props: {
			part: {
				...base,
				output: {
					path,
					revision,
					operation: "create",
					diff: { patch: "@@ -0,0 +1,1 @@\n+hello", added: 5, removed: 0, truncated: true },
				},
			},
		},
	});
	expect(wrapper.text()).toContain("新建文件");
	expect(wrapper.text()).toContain("+5 −0");
	expect(wrapper.get('[data-language="diff"]').text()).toContain("+hello");
	expect(wrapper.text()).toContain("仅显示部分差异");
	await wrapper.setProps({ part: { ...base, output: { path, revision } } });
	expect(wrapper.get('[data-language="json"]').text()).toContain(revision);
	expect(wrapper.find('[data-language="diff"]').exists()).toBe(false);
});
