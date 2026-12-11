import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Attachments } from "./index.ts";

describe("Attachments（Vue）", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("渲染附件状态并在退场动画后回传条目", async () => {
		const onRemove = vi.fn();
		const wrapper = mount(Attachments, {
			props: {
				items: [
					{ uid: "f1", name: "report.pdf", status: "done" },
					{ uid: "f2", name: "scan.txt", status: "uploading" },
				],
				onRemove,
			},
		});
		expect(wrapper.text()).toContain("report.pdf");
		expect(wrapper.text()).toContain("上传中");
		expect(wrapper.find('[role="status"]').exists()).toBe(true);
		expect(wrapper.text()).toContain("PDF");
		await wrapper.get('button[aria-label="移除 report.pdf"]').trigger("click");
		expect(onRemove).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(220);
		expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ uid: "f1" }));
		expect(wrapper.find('button[aria-label="移除 scan.txt"]').exists()).toBe(false);
	});

	it("失败条目经重试按钮回传重试动作", async () => {
		const onRetry = vi.fn();
		const wrapper = mount(Attachments, {
			props: { items: [{ uid: "f1", name: "broken.zip", status: "error" }], onRetry },
		});
		expect(wrapper.text()).toContain("上传未成功");
		await wrapper.get('button[aria-label="重试上传 broken.zip"]').trigger("click");
		expect(onRetry).toHaveBeenCalled();
	});

	it("空列表显示选择入口", () => {
		const wrapper = mount(Attachments, { props: { onSelectFiles: vi.fn() } });
		expect(wrapper.text()).toContain("上传文件");
		expect(wrapper.get("button").attributes("disabled")).toBeUndefined();
	});
});
