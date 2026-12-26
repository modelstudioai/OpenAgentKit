import type { LocalToolsState } from "@openagentkit/sdk/sessions";
import { ConfirmDialog } from "@openagentpack/kit-chat-ui-vue";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { initI18n, setLocale } from "../../i18n/index.ts";
import type { LocalWorkspace } from "../../lib/local-tools.ts";
import LocalApproval from "./local-approval.vue";
import LocalPermission from "./local-permission.vue";
import LocalToolsButton from "./local-tools-button.vue";

enableAutoUnmount(afterEach);
beforeAll(async () => {
	await initI18n();
	await setLocale("zh-CN");
});

const builtins = ["read", "list", "glob", "grep", "write", "edit", "shell"];
function fixture() {
	const state: LocalToolsState = {
		connected: true,
		enabled: false,
		workspace: "demo",
		tools: builtins.map((id) => ({
			id,
			label: id,
			description: "",
			kind: id === "shell" ? "shell" : "file",
			confirmation: ["write", "edit", "shell"].includes(id),
		})),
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
			setPermission: vi.fn(() => true),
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

it("只有已启用的目录显示在按钮上，窄屏可访问标签保留完整名称和状态", async () => {
	const { workspace, state } = fixture();
	state.workspace = "C:\\private\\已授权项目";
	const wrapper = mount(LocalToolsButton, { props: { workspace, state }, attachTo: document.body });
	const trigger = wrapper.get('[data-testid="local-tools-trigger"]');
	expect(trigger.text()).not.toContain("已授权项目");
	await wrapper.setProps({ state: { ...state, enabled: true } });
	expect(trigger.attributes("aria-label")).toBe("本地工具 · 已授权项目 · 已启用");
	expect(trigger.get('[data-testid="local-tools-folder"]').text()).toBe("已授权项目");
	await wrapper.setProps({ state: { ...state, enabled: true, running: "kit_local_list", automatic: true } });
	expect(trigger.attributes("aria-label")).toBe("本地工具 · 已授权项目 · 执行中");
	await trigger.trigger("click");
	await flushPromises();
	expect(document.body.innerHTML).not.toContain("private");
	expect(document.querySelector('[role="dialog"]')?.textContent).toContain("已授权项目");
	await wrapper.setProps({ state: { ...state, connected: false } });
	expect(trigger.text()).not.toContain("已授权项目");
});

it("首次清单可补连，直调没有发送前授权时提示停止重发，暂停优先", async () => {
	const { workspace, state } = fixture();
	const waiting = { ...state, awaitingConnection: true };
	const wrapper = mount(LocalToolsButton, {
		props: { workspace, state: { ...waiting, waitingReason: "catalog" } },
		attachTo: document.body,
	});
	const trigger = wrapper.get('[data-testid="local-tools-trigger"]');
	expect(trigger.text()).toContain("待授权");
	await trigger.trigger("click");
	await flushPromises();
	const dialog = document.querySelector('[role="dialog"]')!;
	expect(dialog.textContent).toContain("启用后可继续本轮");
	await wrapper.setProps({ state: { ...waiting, waitingReason: "direct" } });
	expect(trigger.text()).toContain("需重发");
	expect(dialog.textContent).toContain("文件和终端请求须在发送前授权");
	await wrapper.setProps({
		state: { ...waiting, waitingReason: "catalog", errorCode: "targetChanged", error: "paused" },
	});
	expect(trigger.text()).toContain("已暂停");
	expect(dialog.textContent).toContain("旧请求已暂停");
	expect(dialog.textContent).not.toContain("启用后可继续本轮");
});

it("旧智能体提示改用新版开启新会话，不能重试绑定", async () => {
	const { workspace, state, enable } = fixture();
	const wrapper = mount(LocalToolsButton, {
		props: { workspace, state: { ...state, error: "unsupported", errorCode: "unsupported" } },
		attachTo: document.body,
	});
	const trigger = wrapper.get('[data-testid="local-tools-trigger"]');
	expect(trigger.text()).toContain("暂不支持");
	await trigger.trigger("click");
	await flushPromises();
	const dialog = document.querySelector('[role="dialog"]');
	expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain("使用新版 Kit 发布的智能体开启新会话");
	expect(dialog?.textContent).toContain("继续普通聊天");
	expect(dialog?.textContent).not.toContain("重新检查状态");
	expect(dialog?.querySelector('[data-testid="local-tools-enable"]')).toBeNull();
	expect(enable).not.toHaveBeenCalled();
});

it("设置无自动开关，运行时不能改写入保护，等待重连只按每次确认启用", async () => {
	const { workspace, state, enable } = fixture();
	state.enabled = true;
	state.permission = "session";
	state.ids = builtins;
	const wrapper = mount(LocalToolsButton, { props: { workspace, state }, attachTo: document.body });
	await wrapper.get('[data-testid="local-tools-trigger"]').trigger("click");
	await flushPromises();
	const save = '[data-testid="local-tools-enable"]';
	expect(document.querySelector('[role="switch"]')).toBeNull();
	expect(document.querySelector('[data-testid="local-tools-policy"]')?.textContent).toMatch(
		/会话内自动执行.*切换、刷新或断开后重置/,
	);
	expect(document.querySelector('[role="dialog"]')?.textContent).toContain("恢复每次确认");
	await wrapper.setProps({ locked: true });
	await flushPromises();
	expect(button(save).disabled).toBe(true);
	expect(button('[data-testid="write-target-trigger"]').disabled).toBe(true);
	expect(enable).not.toHaveBeenCalled();
	await wrapper.setProps({ state: { ...state, enabled: false, awaitingConnection: true, permission: "ask" } });
	expect(button(save).disabled).toBe(false);
	button(save).click();
	await flushPromises();
	expect(enable.mock.calls).toEqual([[builtins, false]]);
});

it("未选目录、未启用和断开后隐藏本轮写入位置，不改动草稿", async () => {
	const { workspace, state, enable } = fixture();
	const disconnected = { ...state, connected: false };
	const wrapper = mount(LocalToolsButton, {
		props: { workspace, state: disconnected, modelValue: { location: "none" } },
		attachTo: document.body,
	});
	await wrapper.get('[data-testid="local-tools-trigger"]').trigger("click");
	await flushPromises();
	const target = () => document.querySelector('[data-testid="write-target-trigger"]');
	expect(target()).toBeNull();
	await wrapper.setProps({ state });
	expect(target()).toBeNull();
	await wrapper.setProps({ state: { ...state, enabled: true } });
	expect(target()?.textContent).toContain("只读");
	expect(document.body.textContent).toContain("本轮写入位置");
	await wrapper.setProps({ state: disconnected });
	expect(target()).toBeNull();
	expect(wrapper.emitted("update:modelValue")).toBeUndefined();
	expect(enable).not.toHaveBeenCalled();
});

async function openPermission() {
	button('[data-testid="local-permission-trigger"]').dispatchEvent(
		new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
	);
	await flushPromises();
}

it("仅启用后显示权限按钮，运行期间不能升级但能退回每次确认", async () => {
	const { workspace, state } = fixture();
	const wrapper = mount(LocalPermission, { props: { workspace, state }, attachTo: document.body });
	expect(wrapper.find("button").exists()).toBe(false);
	await wrapper.setProps({ state: { ...state, enabled: true } });
	expect(wrapper.get("button").attributes("aria-label")).toBe("本地工具执行权限 · 每次确认");
	await wrapper.setProps({ locked: true, state: { ...state, enabled: true, permission: "session" } });
	await openPermission();
	expect(button('[data-testid="local-permission-turn"]').hasAttribute("data-disabled")).toBe(true);
	button('[data-testid="local-permission-ask"]').click();
	await flushPromises();
	expect(vi.mocked(workspace.controller.setPermission).mock.calls).toEqual([["ask"]]);
});

it.each(["turn", "session"] as const)("权限菜单 %s 提权须二次确认，旧确认不能在锁定后生效", async (mode) => {
	const { workspace, state } = fixture();
	state.enabled = true;
	const wrapper = mount(LocalPermission, { props: { workspace, state }, attachTo: document.body });
	async function select() {
		await openPermission();
		button(`[data-testid="local-permission-${mode}"]`).click();
		await flushPromises();
		expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("写入保护仍然生效");
		return wrapper.getComponent(ConfirmDialog).props("onConfirm");
	}
	const previous = await select();
	await wrapper.setProps({ locked: true });
	expect(wrapper.findComponent(ConfirmDialog).exists()).toBe(false);
	await wrapper.setProps({ locked: false });
	const confirm = await select();
	previous();
	expect(workspace.controller.setPermission).not.toHaveBeenCalled();
	confirm();
	confirm();
	expect(vi.mocked(workspace.controller.setPermission).mock.calls).toEqual([[mode]]);
});

it("两组独立搜索。无匹配时保留其他组与隐藏勾选，清空后恢复", async () => {
	const { workspace, state, enable } = fixture();
	state.tools.push(
		{ id: "mcp:a", kind: "mcp", label: "Store / stock", summary: "库存查询", description: "", confirmation: true },
		{ id: "mcp:b", kind: "mcp", label: "Docs / search", description: "", confirmation: true },
		{
			id: "skill:a",
			kind: "skill",
			label: "Release",
			source: "project",
			directory: ".agents",
			description: "",
			confirmation: false,
		},
		{ id: "skill:b", kind: "skill", label: "Notes", source: "user", description: "", confirmation: false },
	);
	const wrapper = mount(LocalToolsButton, { props: { workspace, state }, attachTo: document.body });
	await wrapper.get('[data-testid="local-tools-trigger"]').trigger("click");
	await flushPromises();
	const search = async (kind: string, value: string) => {
		const input = document.querySelector<HTMLInputElement>(`[data-testid="local-tools-search-${kind}"]`)!;
		input.value = value;
		input.dispatchEvent(new Event("input", { bubbles: true }));
		await flushPromises();
	};
	const shown = () =>
		Array.from(document.querySelectorAll<HTMLInputElement>("[data-tool-id]"), (x) => x.dataset.toolId);
	document.querySelector<HTMLInputElement>('[data-tool-id="mcp:a"]')!.click();
	await search("mcp", " 库存 ");
	await search("skill", "项目");
	expect(shown()).toEqual(["mcp:a", "skill:a"]);
	await search("mcp", "STORE");
	expect(shown()).toEqual(["mcp:a", "skill:a"]);
	await search("mcp", "unmatched");
	expect(shown()).toEqual(["skill:a"]);
	expect(document.body.textContent).toContain("没有匹配的 MCP 工具");
	button('fieldset button[aria-label="清空搜索"]').click();
	await flushPromises();
	expect(shown()).toEqual(["mcp:a", "mcp:b", "skill:a"]);
	expect(document.querySelector<HTMLInputElement>('[data-tool-id="mcp:a"]')?.checked).toBe(true);
	await search("mcp", "docs");
	document.querySelector<HTMLInputElement>('[data-tool-id="skill:a"]')!.click();
	await flushPromises();
	button('[data-testid="local-tools-enable"]').click();
	await flushPromises();
	expect(enable.mock.calls).toEqual([[[...builtins, "mcp:a", "skill:a"], false]]);
});

it("工作目录整体启用文件和终端，只添加勾选的扩展", async () => {
	const { workspace, state, enable } = fixture();
	state.tools.push(
		{ id: "skill:demo", label: "demo", description: "", kind: "skill", confirmation: false },
		{ id: "mcp:lookup", label: "lookup", description: "", kind: "mcp", confirmation: true },
	);
	const wrapper = mount(LocalToolsButton, { props: { workspace, state }, attachTo: document.body });
	await wrapper.get('[data-testid="local-tools-trigger"]').trigger("click");
	await flushPromises();
	const dialog = document.querySelector('[role="dialog"]')!;
	expect(dialog.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
	expect(dialog.querySelectorAll("input:checked")).toHaveLength(0);
	expect(dialog.textContent).toContain("工作目录以外");
	const save = button('[data-testid="local-tools-enable"]');
	expect(save.disabled).toBe(false);
	dialog.querySelector<HTMLInputElement>('[data-tool-id="mcp:lookup"]')!.click();
	await flushPromises();
	save.click();
	await flushPromises();
	expect(enable.mock.calls).toEqual([[[...builtins, "mcp:lookup"], false]]);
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
	expect(body.querySelector('[data-testid="local-tools-included"]')?.textContent).toContain("终端命令");
	expect(body.querySelector('input[type="checkbox"]')).toBeNull();
	expect(body.contains(button('[data-testid="local-tools-enable"]'))).toBe(false);
});

it("旧宿主未返回授权标识时只允许升级后重连，不显示重新核对旧请求", async () => {
	const { workspace, state } = fixture();
	const wrapper = mount(LocalToolsButton, {
		props: { workspace, state: { ...state, connected: false, errorCode: "upgradeRequired", error: "upgrade" } },
		attachTo: document.body,
	});
	await wrapper.get('[data-testid="local-tools-trigger"]').trigger("click");
	await flushPromises();
	const dialog = document.querySelector('[role="dialog"]');
	expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain("请升级并重启 CLI 或桌面端");
	expect(dialog?.textContent).not.toContain("重新检查状态");
	expect(dialog?.querySelector('[data-testid="local-tools-enable"]')).toBeNull();
	expect(dialog?.querySelector('[data-testid="local-tools-connect"]')).not.toBeNull();
});

it("目标变化时显示暂停原因，不能在设置中重试或保存旧请求", async () => {
	const { workspace, state } = fixture();
	const wrapper = mount(LocalToolsButton, {
		props: { workspace, state: { ...state, enabled: true, errorCode: "targetChanged", error: "paused" } },
		attachTo: document.body,
	});
	const trigger = wrapper.get('[data-testid="local-tools-trigger"]');
	expect(trigger.text()).toContain("已暂停");
	await trigger.trigger("click");
	await flushPromises();
	const dialog = document.querySelector('[role="dialog"]');
	expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain("停止本轮后重新发起");
	expect(dialog?.textContent).not.toContain("重新检查状态");
	expect(dialog?.querySelector('[data-testid="local-tools-enable"]')).toBeNull();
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

it.each(["turn", "session"] as const)("审批卡 %s 仅在确认原待办后授权，变更和取消使旧确认失效", async (mode) => {
	const { workspace, state } = fixture();
	const call = {
		request_event_id: "request-1",
		call_id: "write",
		name: "kit_local_write",
		arguments: { path: "example.txt", content: "new" },
	};
	state.enabled = true;
	state.pending = call;
	const stop = vi.fn();
	const wrapper = mount(LocalApproval, { props: { workspace, state, call, stop }, attachTo: document.body });
	const option = wrapper.get(`[data-testid="local-tools-allow-${mode}"]`);
	await option.trigger("click");
	await flushPromises();
	const first = wrapper.getComponent(ConfirmDialog);
	expect(first.props("confirmLabel")).toBe(mode === "turn" ? "本轮允许" : "会话允许");
	expect(first.props("body")).toContain("部分写入需要再次确认");
	const cancelled = first.props("onConfirm");
	first.props("onCancel")();
	await option.trigger("click");
	await flushPromises();
	const stale = wrapper.getComponent(ConfirmDialog).props("onConfirm");
	const next = { ...call, request_event_id: "request-2" };
	state.pending = next;
	await wrapper.setProps({ call: next });
	cancelled();
	stale();
	expect(workspace.controller.decide).not.toHaveBeenCalled();
	await wrapper.get(`[data-testid="local-tools-allow-${mode}"]`).trigger("click");
	await flushPromises();
	wrapper.getComponent(ConfirmDialog).props("onConfirm")();
	expect(vi.mocked(workspace.controller.decide).mock.calls).toEqual([[mode, next]]);
	expect(workspace.controller.setPermission).not.toHaveBeenCalled();
});

it("拒绝、允许一次和停止仅处理当前待办，无额外提权", async () => {
	const { workspace, state } = fixture();
	const call = {
		request_event_id: "request",
		call_id: "shell",
		name: "kit_local_shell",
		arguments: { command: "pwd" },
	};
	const stop = vi.fn();
	const wrapper = mount(LocalApproval, { props: { workspace, state, call, stop } });
	await wrapper.get('[data-testid="local-tools-deny"]').trigger("click");
	await wrapper.get('[data-testid="local-tools-allow"]').trigger("click");
	await wrapper.get('[data-testid="local-tools-stop"]').trigger("click");
	expect(vi.mocked(workspace.controller.decide).mock.calls).toEqual([
		[false, call],
		[true, call],
	]);
	expect(stop).toHaveBeenCalledOnce();
	expect(workspace.controller.setPermission).not.toHaveBeenCalled();
});
