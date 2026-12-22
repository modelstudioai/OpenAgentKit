import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SidebarCollapseHandle } from "./index.tsx";

describe("SidebarCollapseHandle 侧栏折叠把手", () => {
	it("展开态：aria-expanded=true、收起文案、左向图标", () => {
		const html = renderToStaticMarkup(<SidebarCollapseHandle collapsed={false} onToggle={() => {}} />);
		expect(html).toContain('aria-expanded="true"');
		expect(html).toContain("收起侧栏");
		expect(html).toContain("M14.6667 14.6667L13.3334 16.0001L14.6667 17.3334");
		// 32 盒图标在 12px 槽内不能被 flex 压缩，否则缩成一个点。
		expect(html).toContain('class="shrink-0"');
	});

	it("收起态：aria-expanded=false、展开文案、切到右向图标", () => {
		const html = renderToStaticMarkup(<SidebarCollapseHandle collapsed onToggle={() => {}} />);
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain("展开侧栏");
		expect(html).toContain("M13.3333 14.6667L14.6666 16.0001L13.3333 17.3334");
	});

	it("移动端默认隐藏，hideOnMobile=false 时常驻；strings 可覆盖文案", () => {
		const hidden = renderToStaticMarkup(<SidebarCollapseHandle collapsed={false} onToggle={() => {}} />);
		expect(hidden).toContain("hidden md:grid");
		const always = renderToStaticMarkup(
			<SidebarCollapseHandle collapsed={false} onToggle={() => {}} hideOnMobile={false} />,
		);
		expect(always).not.toContain("hidden md:grid");
		const overridden = renderToStaticMarkup(
			<SidebarCollapseHandle collapsed={false} onToggle={() => {}} strings={{ collapse: "收起菜单" }} />,
		);
		expect(overridden).toContain("收起菜单");
	});
});
