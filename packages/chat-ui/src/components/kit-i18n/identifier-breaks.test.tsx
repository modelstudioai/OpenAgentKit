// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { withIdentifierBreaks } from "./index.ts";

it("窄栏工具名按词分行，手输的斜杠命令仍是完整文本", () => {
	expect(renderToStaticMarkup(<span>{withIdentifierBreaks("kit_local_call")}</span>)).toContain("local_<wbr");
	expect(withIdentifierBreaks("/frontend-design 审查")).toBe("/frontend-design 审查");
});

it("长工具名和路径可在分隔符后换行，渲染后仍保留完整原文", () => {
	const text = "调用 search_customer_feedback_by_channel 读取 reports/weekly/feedback.csv & 备注";
	const html = renderToStaticMarkup(<span>{withIdentifierBreaks(text)}</span>);
	const body = new DOMParser().parseFromString(html, "text/html").body;
	expect(body.textContent).toBe(text);
	const breaks = Array.from(body.querySelectorAll("wbr"), (node) => node.previousSibling?.textContent?.at(-1));
	expect(breaks).toEqual(expect.arrayContaining(["_", "/"]));
});
