import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IconStack } from "./index.tsx";

const logo = (name: string) => <span data-logo={name} />;

describe("IconStack", () => {
	it("默认最多 3 个条目重叠堆叠，溢出渲染 +N", () => {
		const html = renderToStaticMarkup(<IconStack items={[logo("a"), logo("b"), logo("c"), logo("d"), logo("e")]} />);
		expect(html).toContain('data-logo="a"');
		expect(html).toContain('data-logo="c"');
		expect(html).not.toContain('data-logo="d"');
		expect(html).toContain("+2");
	});

	it("未超上限时不出溢出计数", () => {
		const html = renderToStaticMarkup(<IconStack items={[logo("a"), logo("b")]} />);
		expect(html).toContain('data-logo="b"');
		expect(html).not.toContain("+");
	});

	it("max 可调", () => {
		const html = renderToStaticMarkup(<IconStack items={[logo("a"), logo("b")]} max={1} />);
		expect(html).toContain('data-logo="a"');
		expect(html).not.toContain('data-logo="b"');
		expect(html).toContain("+1");
	});
});
