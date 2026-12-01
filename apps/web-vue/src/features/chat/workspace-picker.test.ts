import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import type { WorkspaceSnapshot } from "../../lib/local-workspace.ts";
import WorkspacePicker from "./workspace-picker.vue";

vi.mock("../../i18n/index.ts", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("opens the file or directory dialog from the primary button and hides controls without a local grant", async () => {
	const change = vi.fn();
	const state: WorkspaceSnapshot = { available: true, busy: false, error: null, selection: null };
	const wrapper = mount(WorkspacePicker, { props: { state, disabled: false, onChange: change } });
	const button = wrapper.get('button[aria-label="sender.chooseWorkspace"]');
	await button.trigger("click");
	expect(change).toHaveBeenCalledWith("any");
	await wrapper.setProps({ disabled: true });
	expect(button.attributes("disabled")).toBeDefined();
	await wrapper.setProps({ state: { ...state, available: false } });
	expect(wrapper.find("button").exists()).toBe(false);
	wrapper.unmount();
});
