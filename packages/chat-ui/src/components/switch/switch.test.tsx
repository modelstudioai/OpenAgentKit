import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Switch } from "./index.tsx";

describe("Switch", () => {
	it("role=switch + aria-checked，滑块随选中位移", () => {
		const html = renderToStaticMarkup(<Switch checked aria-label="联网搜索" />);
		expect(html).toContain('role="switch"');
		expect(html).toContain('aria-checked="true"');
		expect(html).toContain('aria-label="联网搜索"');
		expect(html.match(/data-checked/g)).toHaveLength(2);
	});

	it("未选中不出 data-checked，disabled 透传", () => {
		const html = renderToStaticMarkup(<Switch checked={false} disabled />);
		expect(html).not.toContain("data-checked");
		expect(html).toContain("disabled");
	});
});
