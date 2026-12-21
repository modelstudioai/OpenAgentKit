import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PillButton } from "./index.tsx";

describe("PillButton", () => {
	it("32px 胶囊：icon + 主文案 + 缺省 chevron-down", () => {
		const html = renderToStaticMarkup(<PillButton icon={<svg data-icon="" />}>知识库</PillButton>);
		expect(html).toContain("知识库");
		expect(html).toContain("data-icon");
		expect(html).toContain("m6 9 6 6 6-6");
	});

	it("trailing 接管右侧插槽（已选计数），不再渲染内置 chevron", () => {
		const html = renderToStaticMarkup(<PillButton trailing={<span data-count="">3</span>}>知识库</PillButton>);
		expect(html).toContain("data-count");
		expect(html).not.toContain("m6 9 6 6 6-6");
	});

	it("chevron=false 时既无 trailing 也无指示", () => {
		const html = renderToStaticMarkup(<PillButton chevron={false}>发送</PillButton>);
		expect(html).not.toContain("m6 9 6 6 6-6");
	});
});
