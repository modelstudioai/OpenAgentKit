import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SidebarCollapseHandle } from "./index.tsx";

describe("SidebarCollapseHandle 侧栏折叠把手", () => {
	it("展开态：aria-expanded=true、收起文案、左向箭头", () => {
		const html = renderToStaticMarkup(<SidebarCollapseHandle collapsed={false} onToggle={() => {}} />);
		expect(html).toContain('aria-expanded="true"');
		expect(html).toContain("收起侧栏");
		expect(html).toContain("m15 18-6-6 6-6");
	});

	it("收起态：aria-expanded=false、展开文案、右向箭头", () => {
		const html = renderToStaticMarkup(<SidebarCollapseHandle collapsed onToggle={() => {}} />);
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain("展开侧栏");
		expect(html).toContain("m9 18 6-6-6-6");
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
