import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { ConfirmDialog } from "@openagentpack/kit-chat-ui-vue";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initI18n, setLocale } from "../../i18n/index.ts";
import type { LocalWorkspace } from "../../lib/local-tools.ts";
import LocalApproval from "./local-approval.vue";
import LocalToolsButton from "./local-tools-button.vue";

enableAutoUnmount(afterEach);
beforeAll(async () => {
	await initI18n();
	await setLocale("zh-CN");
});

function fixture() {
	const state: LocalToolsState = {
		connected: true,
		enabled: false,
		workspace: "demo",
		tools: [{ id: "read", label: "read", description: "", kind: "file", confirmation: false }],
		diagnostics: [],
		awaitingConnection: false,
		ids: [],
		automatic: false,
		busy: false,
	};
	const enable = vi.fn().mockResolvedValue(undefined);
	const workspace = {
		controller: {
			subscribe: () => () => {},
			getSnapshot: () => state,
			enable,
			decide: vi.fn(),
		},
		command: () => "CLI preview",
	} as unknown as LocalWorkspace;
	return { workspace, state, enable };
}

function button(selector: string) {
	const element = document.querySelector<HTMLButtonElement>(selector);
	if (!element) throw new Error(selector);
	return element;
}

it("新回合锁定时撤销未提交的全自动确认，等待重连仍可逐次确认", async () => {
	const { workspace, state, enable } = fixture();
	const wrapper = mount(LocalToolsButton, { props: { workspace, state }, attachTo: document.body });
	await wrapper.get('[data-testid="local-tools-trigger"]').trigger("click");
	await flushPromises();
	const automatic = '[role="switch"]';
	const save = '[data-testid="local-tools-enable"]';
	button(automatic).click();
	await flushPromises();
	button(save).click();
	await flushPromises();
	expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("为当前会话启用全自动");
	const oldConfirm = wrapper.getComponent(ConfirmDialog).props("onConfirm");
	await wrapper.setProps({ locked: true });
	await flushPromises();
	expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	expect(button(save).disabled).toBe(true);
	expect(button(automatic).getAttribute("aria-checked")).toBe("false");
	expect(enable).not.toHaveBeenCalled();
	await wrapper.setProps({ state: { ...state, awaitingConnection: true } });
	expect(button(automatic).disabled).toBe(true);
	expect(button(save).disabled).toBe(false);
	oldConfirm();
	expect(enable).not.toHaveBeenCalled();
	button(save).click();
	await flushPromises();
	expect(enable.mock.calls).toEqual([[["read"], false]]);
});

it("CLI 连接表单独立于说明和工具滚动区，连接状态变化时重置滚动位置", async () => {
	const { workspace, state } = fixture();
	const wrapper = mount(LocalToolsButton, {
		props: { workspace, state: { ...state, connected: false } },
		attachTo: document.body,
	});
	await wrapper.get('[data-testid="local-tools-trigger"]').trigger("click");
	await flushPromises();
	const command = document.querySelector('[data-testid="local-tools-cli-command"]');
	const body = command?.closest<HTMLElement>(".overflow-y-auto");
	if (!body) throw new Error("缺少说明滚动区");
	const connect = button('[data-testid="local-tools-connect"]');
	expect(body.contains(connect)).toBe(false);
	expect(connect.disabled).toBe(true);
	for (const field of ["port", "code"]) {
		const input = document.querySelector(`[data-testid="local-tools-${field}"]`);
		expect(connect.form?.contains(input)).toBe(true);
	}
	body.scrollTop = 180;
	await wrapper.setProps({ state });
	expect(body.scrollTop).toBe(0);
	expect(body.querySelector('[data-tool-id="read"]')).not.toBeNull();
	expect(body.contains(button('[data-testid="local-tools-enable"]'))).toBe(false);
});

it("编辑确认完整展示前后文本，同一调用的新待办独立展开原始参数", async () => {
	const { workspace, state } = fixture();
	const call = {
		request_event_id: "request-1",
		call_id: "edit",
		name: "kit_local_edit",
		arguments: { path: "example.txt", old_text: "old", new_text: "new" },
	};
	const wrapper = mount(LocalApproval, { props: { workspace, state, call, stop: vi.fn() } });
	expect(
		wrapper
			.findAll("pre")
			.slice(0, 2)
			.map((pre) => pre.text()),
	).toEqual(["old", "new"]);
	wrapper.get("details").element.open = true;
	await wrapper.setProps({ state: { ...state, busy: true } });
	expect(wrapper.get("details").element.open).toBe(true);
	await wrapper.setProps({
		call: { ...call, request_event_id: "request-2", arguments: { ...call.arguments, new_text: "updated" } },
	});
	expect(wrapper.get("details").element.open).toBe(false);
	expect(wrapper.get("details pre").text()).toContain("updated");
	expect(workspace.controller.decide).not.toHaveBeenCalled();
});
