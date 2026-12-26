import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeAll, expect, it } from "vitest";
import { initI18n, setLocale } from "../../i18n/index.ts";
import WriteTargetButton from "./write-target-button.vue";

enableAutoUnmount(afterEach);
beforeAll(async () => {
	await initI18n();
	await setLocale("zh-CN");
});

it("自动判断显示文件名，未手选时不覆盖草稿，手选后不再带自动来源", async () => {
	const wrapper = mount(WriteTargetButton, {
		props: { preview: { location: "cloud", path: "/mnt/session/outputs/report.md", source: "inferred" } },
		attachTo: document.body,
	});
	const trigger = wrapper.get("button");
	expect(trigger.text()).toContain("自动 · 仅云端 · report.md");
	expect(trigger.attributes("aria-label")).toContain("/mnt/session/outputs/report.md");
	await wrapper.setProps({ preview: { location: "confirm", source: "inferred" } });
	expect(trigger.text()).toContain("自动 · 写入前确认");
	await trigger.trigger("click");
	await flushPromises();
	expect(document.querySelector<HTMLInputElement>('input[value="normal"]')?.checked).toBe(true);
	expect(document.body.textContent).toContain("保存位置不明确");
	document.querySelector<HTMLInputElement>('input[value="local"]')!.click();
	await flushPromises();
	expect(wrapper.emitted("update:modelValue")).toBeUndefined();
	document.querySelector<HTMLButtonElement>(".kit-approval-primary")!.click();
	await flushPromises();
	expect(wrapper.emitted("update:modelValue")).toEqual([[{ location: "local" }]]);
});

it("从云端切换到本机，拒绝越界路径并仅保存本机相对路径", async () => {
	const wrapper = mount(WriteTargetButton, {
		props: { modelValue: { location: "cloud", path: "/mnt/session/outputs/a.md" } },
		attachTo: document.body,
	});
	await wrapper.get("button").trigger("click");
	await flushPromises();
	const save = document.querySelector<HTMLButtonElement>(".kit-approval-primary")!;
	const path = document.querySelector<HTMLInputElement>('input[autocomplete="off"]')!;
	expect(path.value).toBe("/mnt/session/outputs/a.md");
	document.querySelector<HTMLInputElement>('input[value="local"]')!.click();
	await flushPromises();
	expect(path.value).toBe("");
	path.value = "../a.md";
	path.dispatchEvent(new Event("input", { bubbles: true }));
	await flushPromises();
	expect(save.disabled).toBe(true);
	path.value = "docs/a.md";
	path.dispatchEvent(new Event("input", { bubbles: true }));
	await flushPromises();
	expect(wrapper.emitted("update:modelValue")).toBeUndefined();
	save.click();
	await flushPromises();
	expect(wrapper.emitted("update:modelValue")).toEqual([[{ location: "local", path: "docs/a.md" }]]);
});
