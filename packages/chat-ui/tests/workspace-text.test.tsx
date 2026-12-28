import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { HighlightTokens, Markdown } from "../src/workspace-text.tsx";

it("轻量入口按文本展示 HTML、图片语法和工具输出", () => {
	const value = '<img src="https://example.invalid/a"> ![图](example.jpg)';
	const body = renderToStaticMarkup(<Markdown>{value}</Markdown>);
	const tool = renderToStaticMarkup(<HighlightTokens text={value} language="json" />);
	for (const html of [body, tool]) {
		expect(html).not.toContain("<img");
		expect(html).toContain("&lt;img");
		expect(html).toContain("![图](example.jpg)");
	}
});
