import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AsidePanelSection } from "./index.tsx";

describe("资源分区高度", () => {
	it("可滚动且可折叠的分区展开时保留单行高度下限，折叠时不占位", () => {
		const html = renderToStaticMarkup(
			<AsidePanelSection title="技能" count={1} collapsible scrollable>
				<div>行</div>
			</AsidePanelSection>,
		);
		// 面板变矮时分区按内容比例收缩，没有下限会连一条数据都显示不全。
		expect(html).toContain("min-h-[var(--kit-aside-section-min)]");
		expect(html).toContain("flex-none");
	});

	it("不可折叠的可滚动分区同样带下限；非滚动分区不设限", () => {
		const scrollable = renderToStaticMarkup(
			<AsidePanelSection title="工具" scrollable>
				<div>行</div>
			</AsidePanelSection>,
		);
		expect(scrollable).toContain("min-h-[var(--kit-aside-section-min)]");
		const plain = renderToStaticMarkup(
			<AsidePanelSection title="Agent">
				<div>行</div>
			</AsidePanelSection>,
		);
		expect(plain).not.toContain("kit-aside-section-min");
	});
});
