import { AgentSummarySchema } from "@openagentkit/sdk/protocol";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { initI18n, setLocale } from "../../i18n/index.ts";
import AsidePanel from "./aside-panel.vue";

enableAutoUnmount(afterEach);
beforeAll(async () => {
	await initI18n();
	await setLocale("zh-CN");
});
afterEach(() => vi.restoreAllMocks());

function fixture() {
	return {
		agent: null,
		resources: null,
		memories: null,
		artifacts: [],
		onArtifactOpen: vi.fn(),
		onArtifactDownload: vi.fn(),
	};
}

it("无产物不占位，首拉失败可重试，补取失败不影响现有文件", async () => {
	const props = fixture();
	const wrapper = mount(AsidePanel, { props: { ...props, artifactsLoading: true } });
	expect(wrapper.find("summary").exists()).toBe(false);
	await wrapper.setProps({ artifactsLoading: false, artifactsError: true });
	expect(wrapper.find("summary").exists()).toBe(false);
	expect(wrapper.get('[role="status"]').text()).toContain("产物列表加载失败");
	const artifacts = [{ file_id: "f1", filename: "上半年销售情况汇总.pdf", content_type: "application/pdf" }];
	await wrapper.setProps({ artifacts });
	await wrapper.get('[aria-label="打开 上半年销售情况汇总.pdf"]').trigger("click");
	await wrapper.get('[aria-label="下载 上半年销售情况汇总.pdf"]').trigger("click");
	expect(props.onArtifactOpen).toHaveBeenCalledWith("f1", "application/pdf");
	expect(props.onArtifactDownload).toHaveBeenCalledWith("f1");
	await wrapper.get('[role="status"] button').trigger("click");
	expect(wrapper.emitted("artifacts-retry")).toHaveLength(1);
	await wrapper.setProps({ artifacts: [], artifactsError: false });
	expect(wrapper.find("summary").exists()).toBe(false);
	expect(wrapper.find("[role=status]").exists()).toBe(false);
});

it("长列表按面板可见区和真实行高挂载，滚动时保留键盘焦点与相邻文件，隐藏后卸载", async () => {
	const props = fixture();
	const artifacts = Array.from({ length: 500 }, (_, i) => ({ file_id: `file-${i}`, filename: `报告-${i}.txt` }));
	const wrapper = mount(AsidePanel, { props: { ...props, artifacts }, attachTo: document.body });
	await nextTick();
	expect(wrapper.findAll("li").length).toBeLessThanOrEqual(24);
	const viewport = wrapper.get("[data-kit-aside-scroll]");
	const panel = viewport.element;
	const list = wrapper.get("ul").element;
	const height = 38;
	const offset = 110;
	Object.defineProperty(panel, "clientHeight", { value: 10 * height });
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(height);
	vi.spyOn(list, "getBoundingClientRect").mockImplementation(
		() => new DOMRect(0, offset - panel.scrollTop, 280, artifacts.length * height),
	);
	window.dispatchEvent(new Event("resize"));
	await nextTick();
	const selected = wrapper.get<HTMLButtonElement>('[aria-posinset="2"] button').element;
	selected.focus();
	panel.scrollTop = offset + 250 * height;
	await viewport.trigger("scroll");
	expect(wrapper.findAll("li")).toHaveLength(10 + 6 * 2 + 3);
	expect(document.activeElement).toBe(selected);
	expect(wrapper.find('[aria-posinset="3"]').exists()).toBe(true);
	const row = wrapper.get('[aria-posinset="251"]');
	expect(row.attributes("aria-setsize")).toBe("500");
	await row.get('[aria-label="打开 报告-250.txt"]').trigger("click");
	expect(props.onArtifactOpen).toHaveBeenCalledWith("file-250", undefined);
	panel.scrollTop = offset + 490 * height;
	await viewport.trigger("scroll");
	expect(wrapper.get('[aria-posinset="500"]').text()).toContain("报告-499.txt");
	await wrapper.setProps({ active: false });
	expect(wrapper.find("li").exists()).toBe(false);
	await wrapper.setProps({ active: true, artifacts: artifacts.slice(0, 40) });
	expect(wrapper.findAll("li")).toHaveLength(40);
});

it("Vue 资源面板将压缩包和无沙箱的 HTML 仅作为下载提供", async () => {
	const props = fixture();
	const artifacts = [
		{ file_id: "zip", filename: "素材.zip" },
		{ file_id: "html", filename: "报告.html" },
	];
	const wrapper = mount(AsidePanel, { props: { ...props, artifacts } });
	for (const file of artifacts) expect(wrapper.find(`[aria-label="打开 ${file.filename}"]`).exists()).toBe(false);
	await wrapper.get('[aria-label="下载 报告.html"]').trigger("click");
	expect(props.onArtifactDownload).toHaveBeenCalledWith("html");
});

it("仅溢出的 Agent 描述允许展开，切换会话后保留分区折叠状态并重置正文展开", async () => {
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(40);
	const height = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(80);
	const agent = AgentSummarySchema.parse({
		slug: "first",
		display_name: "助理",
		description: "协助调研",
		capabilities: {},
	});
	const wrapper = mount(AsidePanel, {
		props: {
			...fixture(),
			agent,
			artifacts: [{ file_id: "file1", filename: "简报.md" }],
			resources: { skills: [{ name: "research" }], tools: [{ name: "query", permission: "ask" }], mcp_servers: [] },
			memories: [{ name: "项目记录" }],
		},
	});
	await nextTick();
	expect(wrapper.text()).toContain("每次询问");
	expect(wrapper.findAll("summary").map((summary) => summary.text().replace(/\s*\d+$/, ""))).toEqual([
		"Agent 信息",
		"产物",
		"技能与 MCP",
		"工具",
		"记忆库",
	]);
	await wrapper.get("button[aria-expanded=false]").trigger("click");
	expect(wrapper.get("button[aria-expanded=true]").text()).toBe("收起");
	const files = wrapper.findAll<HTMLDetailsElement>("details")[1]!;
	files.element.open = false;
	await files.trigger("toggle");
	expect(wrapper.emitted("update:collapsedSections")?.at(-1)).toEqual([["artifacts"]]);
	await wrapper.setProps({ active: false });
	await wrapper.setProps({ active: true, agent: { ...agent, slug: "second" } });
	await nextTick();
	expect(wrapper.findAll<HTMLDetailsElement>("details")[1]?.element.open).toBe(false);
	expect(wrapper.get("button[aria-expanded=false]").text()).toBe("展开全文");
	height.mockReturnValue(40);
	await wrapper.setProps({ agent: { ...agent, description: "短介绍" } });
	await nextTick();
	expect(wrapper.find("button[aria-expanded]").exists()).toBe(false);
});

it("子任务区只记住整个分区的开合，不保留上次选中的子任务", async () => {
	const wrapper = mount(AsidePanel, {
		props: {
			...fixture(),
			multiAgent: {
				threads: [
					{
						id: "t1",
						name: "research",
						status: "idle",
						messages: [],
						loading: false,
						error: null,
						nextPageToken: null,
						historyAvailable: true,
						loaded: true,
					},
				],
				selectedThreadId: null,
				loading: false,
				error: null,
				selectThread: vi.fn(),
				refreshThreads: vi.fn(),
				loadThreadEvents: vi.fn(),
			},
		},
	});
	const [section, task] = wrapper.findAll<HTMLDetailsElement>("details");
	task!.element.open = true;
	await task!.trigger("toggle");
	expect(wrapper.emitted("update:collapsedSections")).toBeUndefined();
	section!.element.open = false;
	await section!.trigger("toggle");
	expect(wrapper.emitted("update:collapsedSections")).toEqual([[["sub-agents"]]]);
	await wrapper.setProps({ active: false });
	await wrapper.setProps({ active: true });
	expect(wrapper.findAll<HTMLDetailsElement>("details").map((el) => el.element.open)).toEqual([false, false]);
});
