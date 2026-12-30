// @vitest-environment jsdom
import type { SessionSummary } from "@openagentkit/sdk/protocol";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";
import { filterSessions, SessionList } from "./index.ts";

const sessions: SessionSummary[] = [
	{ session_id: "s1", agent_slug: "writer", title: "季度复盘", created_at: "2026-11-20T00:00:00Z", status: "running" },
	{ session_id: "s2", agent_slug: "reviewer", title: "代码评审", created_at: "2026-11-20T00:00:00Z", status: "idle" },
];

describe("SessionList（Vue）", () => {
	it("按标题过滤", () => {
		expect(filterSessions(sessions, "复盘").map((session) => session.session_id)).toEqual(["s1"]);
		expect(filterSessions(sessions, "")).toHaveLength(2);
	});

	it("点击行回传会话摘要", async () => {
		const wrapper = mount(SessionList, { props: { sessions, activeId: "s1" } });
		await wrapper.findAll("button").at(1)?.trigger("click");
		expect(wrapper.emitted("select")?.[0]?.[0]).toMatchObject({ session_id: "s2" });
	});

	it("编辑态提交重命名", async () => {
		const wrapper = mount(SessionList, { props: { sessions, activeId: null, editingId: "s1" } });
		const input = wrapper.get("input");
		await input.setValue("新的标题");
		await input.trigger("keydown", { key: "Enter" });
		expect(wrapper.emitted("edited")?.[0]).toEqual(["s1", "新的标题"]);
	});

	it("状态行的菜单和选择按钮可独立操作，编辑时卸载菜单", async () => {
		const wrapper = mount(SessionList, {
			props: { sessions, variant: "workspace", activeId: "s1", activeStatus: "attention" },
			slots: { menu: () => h("button", { type: "button", "aria-label": "更多操作" }) },
		});
		const row = wrapper.get('[data-session-row="s1"]');
		expect(row.get('[role="img"]').attributes("aria-label")).toBe("等待");
		await row.get('[aria-label="更多操作"]').trigger("click");
		expect(wrapper.emitted("select")).toBeUndefined();
		await row.get('[aria-current="true"]').trigger("click");
		expect(wrapper.emitted("select")?.[0]?.[0]).toMatchObject({ session_id: "s1" });
		await wrapper.setProps({ editingId: "s1" });
		expect(row.find('[aria-label="更多操作"]').exists()).toBe(false);
		await row.get("input").trigger("keydown", { key: "Escape" });
		expect(wrapper.emitted("edit-end")?.[0]).toEqual(["s1"]);
		expect(wrapper.emitted("edited")).toBeUndefined();
	});

	it("长列表按需挂载，定位新选中项后不因状态刷新抢回滚动位置", async () => {
		const rows = Array.from({ length: 500 }, (_, n) => ({
			session_id: "row-" + n,
			agent_slug: "writer",
			title: "文档 " + n,
			created_at: "2026-11-20T00:00:00Z",
		}));
		const wrapper = mount(SessionList, { props: { sessions: rows, variant: "workspace" } });
		const list = wrapper.get("nav").element;
		Object.defineProperty(list, "clientHeight", { value: 360 });
		expect(wrapper.findAll("[data-session-row]").length).toBeLessThan(40);
		await wrapper.setProps({ activeId: "row-250" });
		expect(list.scrollTop).toBeGreaterThan(8000);
		expect(wrapper.get('[aria-current="true"]').text()).toBe("文档 250");
		await wrapper.get('[data-session-row="row-250"] button').trigger("focusin");
		list.scrollTop = 0;
		await wrapper.get("nav").trigger("scroll");
		await new Promise(requestAnimationFrame);
		await wrapper.setProps({ activeStatus: "running", sessions: [...rows] });
		expect(list.scrollTop).toBe(0);
		expect(wrapper.find('[data-session-row="row-0"]').exists()).toBe(true);
		expect(wrapper.find('[data-session-row="row-249"]').exists()).toBe(true);
		expect(wrapper.find('[data-session-row="row-251"]').exists()).toBe(true);
		expect(wrapper.findAll("[data-session-row]").length).toBeLessThan(40);
		wrapper.unmount();
	});
});
