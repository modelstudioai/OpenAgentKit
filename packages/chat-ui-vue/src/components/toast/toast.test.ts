// @vitest-environment jsdom
import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, type VNode } from "vue";
import ToastViewport from "./index.vue";
import { useToasts } from "./use-toasts.ts";

// 弹层经 Teleport 挂到 body：以 document 为准断言。
const mounted: VueWrapper[] = [];

function mountHost(render: () => VNode) {
	const Host = defineComponent({ setup: () => () => render() });
	mounted.push(mount(Host, { attachTo: document.body }));
	return nextTick();
}

afterEach(() => {
	while (mounted.length) mounted.pop()?.unmount();
	document.body.innerHTML = "";
	vi.useRealTimers();
});

describe("ToastViewport（Vue）", () => {
	it("通知卡渲染 role=alert、标题、描述与关闭钮，点击回传 id", async () => {
		const dismissed: string[] = [];
		await mountHost(() =>
			h(ToastViewport, {
				toasts: [
					{
						id: "toast-1",
						variant: "error",
						title: "下载失败，请稍后重试",
						description: "文件不存在或已过期，无法下载",
					},
				],
				onDismiss: (id: string) => dismissed.push(id),
			}),
		);
		const alert = document.body.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("下载失败，请稍后重试");
		expect(alert?.textContent).toContain("文件不存在或已过期，无法下载");
		const close = alert?.querySelector('button[aria-label="关闭通知"]');
		expect(close).not.toBeNull();
		close!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		expect(dismissed).toEqual(["toast-1"]);
	});

	it("success 变体渲染成功色圆圈对勾而非错误圆圈 X", async () => {
		await mountHost(() => h(ToastViewport, { toasts: [{ id: "toast-1", variant: "success", title: "会话已归档" }] }));
		const alert = document.body.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("会话已归档");
		expect(alert?.querySelector("svg")?.getAttribute("class")).toContain("text-[var(--kit-success)]");
		expect(alert?.querySelector("svg path")?.getAttribute("d")).toContain("m9 12 2 2 4-4");
	});

	it("列表为空时整块不渲染", async () => {
		await mountHost(() => h(ToastViewport, { toasts: [] }));
		expect(document.body.querySelector('[role="alert"]')).toBeNull();
	});

	it("useToasts：push 出现通知卡，5 秒自动到期，duration 0 常驻", async () => {
		vi.useFakeTimers();
		// hook 必须在 setup 内调用：放进 render 会随重渲染反复建新 store。
		let captured!: ReturnType<typeof useToasts>;
		const Host = defineComponent({
			setup() {
				captured = useToasts();
				const { toasts, dismiss } = captured;
				return { toasts, dismiss };
			},
			render() {
				return h(ToastViewport, { toasts: this.toasts, onDismiss: this.dismiss });
			},
		});
		mounted.push(mount(Host, { attachTo: document.body }));
		const { push, toasts } = captured;
		await nextTick();
		push({ title: "发送失败" });
		await nextTick();
		expect(toasts.value).toHaveLength(1);
		expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("发送失败");
		vi.advanceTimersByTime(5000);
		await nextTick();
		expect(toasts.value).toHaveLength(0);
		expect(document.body.querySelector('[role="alert"]')).toBeNull();
		const id = push({ title: "常驻通知", duration: 0 });
		await nextTick();
		vi.advanceTimersByTime(60000);
		await nextTick();
		expect(toasts.value.map((toast) => toast.id)).toEqual([id]);
	});
});
