// @vitest-environment jsdom
import i18n from "i18next";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import { expect, it, vi } from "vitest";
import zh from "../../i18n/locales/zh-CN/chat.ts";
import { WriteTargetButton } from "./write-target-button.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("自动预览跟随草稿，切换为手选云端后仅保存用户选择", async () => {
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh } } });
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const onChange = vi.fn();
	const preview = { location: "local", source: "inferred", path: "docs/TODO.md" } as const;
	try {
		await act(() => root.render(<WriteTargetButton onChange={onChange} preview={preview} />));
		expect(host.textContent).toContain("自动 · 仅本机 · TODO.md");
		const trigger = host.querySelector("button")!;
		expect(trigger.getAttribute("aria-label")).toContain("docs/TODO.md");
		await act(() => root.render(<WriteTargetButton onChange={onChange} />));
		expect(host.textContent).toBe(zh.writeTarget.trigger);
		await act(() => root.render(<WriteTargetButton onChange={onChange} preview={preview} />));
		await act(async () => trigger.click());
		expect(document.querySelector<HTMLInputElement>('input[value="normal"]')?.checked).toBe(true);
		await act(async () => document.querySelector<HTMLInputElement>('input[value="cloud"]')!.click());
		expect(document.querySelector<HTMLInputElement>('input[autocomplete="off"]')?.value).toBe("");
		expect(onChange).not.toHaveBeenCalled();
		await act(async () => document.querySelector<HTMLButtonElement>(".kit-approval-primary")!.click());
		expect(onChange).toHaveBeenCalledExactlyOnceWith({ location: "cloud" });
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});

it("仅本机拒绝绝对路径，切换至云端清空路径，应用前不改变草稿", async () => {
	await i18n.use(initReactI18next).init({ lng: "zh-CN", resources: { "zh-CN": { chat: zh } } });
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const onChange = vi.fn();
	const input = () => document.querySelector<HTMLInputElement>('input[autocomplete="off"]')!;
	const setPath = async (path: string) =>
		act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), path);
			input().dispatchEvent(new Event("input", { bubbles: true }));
		});
	try {
		await act(() =>
			root.render(<WriteTargetButton value={{ location: "local", path: "docs/a.md" }} onChange={onChange} />),
		);
		await act(async () => host.querySelector("button")!.click());
		const save = document.querySelector<HTMLButtonElement>(".kit-approval-primary")!;
		expect(input().value).toBe("docs/a.md");
		await setPath("/outside.md");
		expect(save.disabled).toBe(true);
		await act(async () => document.querySelector<HTMLInputElement>('input[value="cloud"]')!.click());
		expect(input().value).toBe("");
		await setPath("docs/a.md");
		expect(save.disabled).toBe(true);
		await setPath("/mnt/session/outputs/a.md");
		expect(onChange).not.toHaveBeenCalled();
		await act(async () => save.click());
		expect(onChange).toHaveBeenCalledExactlyOnceWith({ location: "cloud", path: "/mnt/session/outputs/a.md" });
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});
