// @vitest-environment jsdom
import type { SessionSummary } from "@openagentkit/sdk/protocol";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";
import { KitLocaleProvider } from "../kit-i18n/index.ts";
import { SessionSidebar, type SessionSidebarPage } from "./index.ts";

const session: SessionSummary = {
	session_id: "s1",
	agent_slug: "writer",
	title: "季度复盘",
	created_at: "2026-11-20T00:00:00Z",
	status: "idle",
};

describe("SessionSidebar（Vue）", () => {
	it("目录未满一屏也可下滚翻页，加载和失败期间不重复请求，重试后恢复上滑翻页", async () => {
		const recent = { sessions: [session], hasMore: true, onLoadMore: vi.fn(), onRetry: vi.fn() };
		const wrapper = mount(SessionSidebar, { props: { groups: [], error: "分组加载失败", recent } });
		const root = wrapper.get('[data-testid="session-directory-scroll"]');
		await root.trigger("wheel", { deltaY: -80 });
		expect(recent.onLoadMore).not.toHaveBeenCalled();
		await root.trigger("wheel", { deltaY: 80 });
		expect(recent.onLoadMore).toHaveBeenCalledOnce();
		await wrapper.setProps({ recent: { ...recent, loadingMore: true } });
		expect(wrapper.text().match(/正在加载更多会话…/g)).toHaveLength(1);
		await root.trigger("wheel", { deltaY: 80 });
		await wrapper.setProps({ recent: { ...recent, error: "更多会话加载失败" } });
		await root.trigger("wheel", { deltaY: 80 });
		expect(recent.onLoadMore).toHaveBeenCalledOnce();
		await root.get('[data-testid="recent-sessions"] [role="alert"] button').trigger("click");
		expect(recent.onRetry).toHaveBeenCalledOnce();
		await wrapper.setProps({ recent });
		await root.trigger("touchstart", { touches: [{ clientY: 160 }] });
		await root.trigger("touchend", { changedTouches: [{ clientY: 20 }] });
		expect(recent.onLoadMore).toHaveBeenCalledTimes(2);
	});

	it("只给页尾已进入视口的展开组翻页，折叠后不再触发", async () => {
		const group = { id: "writer", name: "写作者", sessions: [session], hasMore: true, onLoadMore: vi.fn() };
		const recent = { sessions: [], hasMore: true, onLoadMore: vi.fn() };
		const wrapper = mount(SessionSidebar, { props: { groups: [group], recent } });
		const root = wrapper.get('[data-testid="session-directory-scroll"]');
		const toggle = wrapper.get('[data-testid="sidebar-group-writer"]');
		await toggle.trigger("click");
		vi.spyOn(root.element, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 240, 420));
		vi.spyOn(root.get('[data-testid="recent-sessions-load-more"]').element, "getBoundingClientRect").mockReturnValue(
			new DOMRect(0, 500, 240, 36),
		);
		root.element.scrollTop = 100;
		await root.trigger("scroll");
		expect(group.onLoadMore).toHaveBeenCalledOnce();
		expect(recent.onLoadMore).not.toHaveBeenCalled();
		await toggle.trigger("click");
		await root.trigger("wheel", { deltaY: 80 });
		expect(group.onLoadMore).toHaveBeenCalledOnce();
	});

	it("目录加载失败保留已有会话，展开详情与重试互不干扰", async () => {
		const message = "目录刷新失败，" + "请检查网络连接。".repeat(15);
		const wrapper = mount(SessionSidebar, {
			props: {
				groups: [{ id: "writer", name: "写作者", sessions: [session], initialized: true }],
				recent: { sessions: [session] },
				error: message,
			},
			attachTo: document.body,
		});
		try {
			const alert = wrapper.get('[role="alert"]');
			const details = alert.get<HTMLDetailsElement>("details");
			expect(wrapper.text()).toContain("写作者");
			expect(wrapper.text()).toContain("季度复盘");
			expect(alert.text()).not.toContain("出错了");
			expect(alert.get("summary").text()).toBe("加载失败");
			expect(details.element.open).toBe(false);
			await alert.get("button").trigger("click");
			expect(wrapper.emitted("reload")).toHaveLength(1);
			expect(details.element.open).toBe(false);
			await alert.get("summary").trigger("click");
			expect(details.element.open).toBe(true);
			expect(details.get("p").text()).toBe(message);
			expect(wrapper.emitted("reload")).toHaveLength(1);
		} finally {
			wrapper.unmount();
		}
	});

	it("最近会话分页失败仅重试对应页并保留原行，语言由宿主提供", async () => {
		const onRetry = vi.fn();
		const wrapper = mount(KitLocaleProvider, {
			props: { locale: "en" },
			slots: {
				default: () =>
					h(SessionSidebar, {
						groups: [],
						recent: { sessions: [session], hasMore: true, error: "Unavailable", onRetry },
					}),
			},
		});
		const recent = wrapper.get('[data-testid="recent-sessions"]');
		expect(recent.text()).toContain("季度复盘");
		expect(recent.get("summary").text()).toBe("Load failed");
		expect(recent.find('[data-testid="recent-sessions-load-more"]').exists()).toBe(false);
		const retry = recent.get('[role="alert"] button');
		expect(retry.text()).toBe("Retry");
		await retry.trigger("click");
		expect(onRetry).toHaveBeenCalledOnce();
		expect(wrapper.getComponent(SessionSidebar).emitted("reload")).toBeUndefined();
	});

	it("渲染智能体分组与最近会话，并回传来源分区", async () => {
		const wrapper = mount(SessionSidebar, {
			props: {
				groups: [{ id: "writer", name: "写作者", sessions: [session], initialized: true, hasMore: false }],
				recent: { sessions: [session], initialized: true, hasMore: false },
				activeId: null,
				searchInput: "",
			},
		});
		expect(wrapper.text()).toContain("写作者");
		expect(wrapper.find('[data-testid="group-sessions-writer"]').exists()).toBe(false);
		await wrapper.get('[data-testid="sidebar-group-writer"]').trigger("click");
		await wrapper.get('[data-testid="group-sessions-writer"] button').trigger("click");
		expect(wrapper.emitted("select")?.[0]?.[1]).toBe("groups");
		expect(wrapper.get('[data-testid="recent-sessions"]').text()).toContain("已在上方分组显示");
		await wrapper.get('[data-testid="sidebar-group-writer"]').trigger("click");
		expect(wrapper.find('[data-testid="group-sessions-writer"]').exists()).toBe(false);
		await wrapper.get('[data-testid="recent-sessions"] button').trigger("click");
		expect(wrapper.emitted("select")?.[1]?.[1]).toBe("recent");
	});

	it("深链打开所属组，目录刷新不重新展开手动折叠的分组，最近仍可分页", async () => {
		const onLoadMore = vi.fn();
		const group = { id: "writer", name: "写作者", sessions: [session], initialized: true };
		const wrapper = mount(SessionSidebar, {
			props: {
				groups: [group],
				recent: { sessions: [session], hasMore: true, onLoadMore },
				activeId: "s1",
				activeGroupId: "writer",
			},
		});
		const toggle = wrapper.get('[data-testid="sidebar-group-writer"]');
		expect(toggle.attributes("aria-expanded")).toBe("true");
		expect(wrapper.get('[aria-current="true"]').text()).toBe("季度复盘");
		await wrapper.get('[data-testid="recent-sessions-load-more"]').trigger("click");
		expect(onLoadMore).toHaveBeenCalledOnce();
		await toggle.trigger("click");
		await wrapper.setProps({ groups: [{ ...group }] });
		expect(toggle.attributes("aria-expanded")).toBe("false");
		expect(wrapper.get('[data-testid="recent-sessions"]').text()).toContain("季度复盘");
	});

	it("打开重复分组时保留最近的选中行和正在重命名的输入框", async () => {
		const rows = [session, { ...session, session_id: "s2", title: "另一份复盘" }];
		const wrapper = mount(SessionSidebar, {
			props: {
				groups: [{ id: "writer", name: "写作者", sessions: rows, initialized: true }],
				recent: { sessions: rows },
				activeId: "s1",
				activeSection: "recent",
				editing: { section: "recent", id: "s2" },
			},
		});
		const recent = wrapper.get('[data-testid="recent-sessions"]');
		const input = recent.get("input");
		await input.setValue("手动修改中");
		await wrapper.get('[data-testid="sidebar-group-writer"]').trigger("click");
		expect(wrapper.findAll('[aria-current="true"]')).toHaveLength(1);
		expect(recent.get('[aria-current="true"]').text()).toBe("季度复盘");
		expect(recent.get("input").element.value).toBe("手动修改中");
	});

	it("未注入检索页时搜索只过滤已加载行，不出检索容器", async () => {
		const wrapper = mount(SessionSidebar, {
			props: {
				groups: [{ id: "writer", name: "写作者", sessions: [session], initialized: true, hasMore: false }],
				recent: { sessions: [session], initialized: true, hasMore: false },
				activeId: null,
				searchInput: "不存在",
			},
		});
		expect(wrapper.findAll("button").some((button) => button.text() === "季度复盘")).toBe(false);
		expect(wrapper.find('[data-testid="session-search-results"]').exists()).toBe(false);
	});

	it("注入检索页后以结果替换目录正文，并按 agent 分组", async () => {
		const wrapper = mount(SessionSidebar, {
			props: {
				groups: [{ id: "writer", name: "写作者", sessions: [session], initialized: true, hasMore: false }],
				recent: { sessions: [session], initialized: true, hasMore: false },
				activeId: null,
				searchInput: "季度",
				search: searchPage(),
			},
		});
		const results = wrapper.find('[data-testid="session-search-results"]');
		expect(results.exists()).toBe(true);
		expect(results.text()).toContain("全部会话");
		expect(results.text()).toContain("季度复盘");
		expect(wrapper.find('[data-testid="search-agent-writer"]').exists()).toBe(true);
		// 目录正文让位：检索态不叠加「最近」分区，避免同一批会话出现两份。
		expect(results.text()).not.toContain("还没有会话记录");
	});

	it("检索结果行点击按 groups 分区回传，分组头可折叠", async () => {
		const wrapper = mount(SessionSidebar, {
			props: {
				groups: [],
				recent: { sessions: [] },
				activeId: null,
				searchInput: "季度",
				search: searchPage(),
			},
		});
		const row = wrapper.findAll("button").find((button) => button.text() === "季度复盘");
		await row?.trigger("click");
		expect(wrapper.emitted("select")?.[0]?.[1]).toBe("groups");

		const toggle = wrapper.get('button[aria-expanded="true"]:has([data-testid="search-agent-writer"])');
		await toggle.trigger("click");
		expect(toggle.attributes("aria-expanded")).toBe("false");
		expect(wrapper.text()).not.toContain("季度复盘");
	});

	it("检索的加载更多、加载态、空态与错误态各自可达", async () => {
		const withProps = (search: SessionSidebarPage) => ({
			groups: [],
			recent: { sessions: [] },
			activeId: null,
			searchInput: "季度",
			search,
		});
		const more = mount(SessionSidebar, { props: withProps(searchPage({ hasMore: true })) });
		expect(more.find('[data-testid="session-search-results-load-more"]').exists()).toBe(true);
		await more.get('[data-testid="session-search-results-load-more"]').trigger("click");
		expect(more.emitted("load-more")).toBeUndefined();

		const loading = mount(SessionSidebar, { props: withProps(searchPage({ loading: true })) });
		expect(loading.text()).toContain("正在加载会话…");

		const empty = mount(SessionSidebar, { props: withProps(searchPage({ sessions: [] })) });
		expect(empty.text()).toContain("没有匹配的会话");

		const failed = mount(SessionSidebar, { props: withProps(searchPage({ error: "搜索会话失败，请重试。" })) });
		expect(failed.get('[role="alert"] summary').text()).toBe("加载失败");
		expect(failed.text()).toContain("搜索会话失败，请重试。");
		expect(failed.text()).not.toContain("没有匹配的会话");
	});
});

function searchPage(overrides: Partial<SessionSidebarPage> = {}): SessionSidebarPage {
	return {
		sessions: [session],
		loading: false,
		loadingMore: false,
		hasMore: false,
		error: null,
		onLoadMore: () => undefined,
		onRetry: () => undefined,
		...overrides,
	};
}
