import { useIsMobile } from "@openagentkit/sdk/hooks";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Layout } from "./index.tsx";

vi.mock("@openagentkit/sdk/hooks", () => ({ useIsMobile: vi.fn(() => false) }));
const isMobileMock = vi.mocked(useIsMobile);

describe("Layout aside 插槽", () => {
	it("桌面端打开：右列渲染面板内容，宽度消费 --kit-aside-width；开关常驻在内容区右上，面板控件不注入关闭按钮", () => {
		const html = renderToStaticMarkup(
			<Layout
				sidebar={<nav />}
				aside={({ closeButton }) => (
					<>
						{closeButton ? <span data-testid="panel-close">{closeButton}</span> : null}
						面板内容
					</>
				)}
				asideOpen
				asideLabel="资源面板"
			>
				<main>正文</main>
			</Layout>,
		);
		expect(html).toContain("面板内容");
		expect(html).toContain("width:var(--kit-aside-width)");
		// 开合只经 Layout 常驻的面板开关（open 时为关闭语义）；面板内关闭按钮仅移动覆盖层注入。
		expect(html).toContain('aria-label="关闭资源面板"');
		expect(html).not.toContain('data-testid="panel-close"');
	});

	it("桌面端收起：内容保持挂载（不丢面板状态），列宽过渡到 0 且不可聚焦", () => {
		const html = renderToStaticMarkup(
			<Layout sidebar={<nav />} aside={<>面板内容</>} asideOpen={false} onAsideOpenChange={() => {}}>
				<main>正文</main>
			</Layout>,
		);
		expect(html).toContain("面板内容");
		expect(html).toContain("width:0px");
		expect(html).toContain("inert");
	});

	it("未传 aside：不渲染右列与开关", () => {
		const html = renderToStaticMarkup(
			<Layout sidebar={<nav />}>
				<main>正文</main>
			</Layout>,
		);
		expect(html).not.toContain("width:var(--kit-aside-width)");
		expect(html).not.toContain("关闭资源面板");
	});

	it("桌面端：页头在内容区白底圆角块内，其下为面板行（正文 + 右列）", () => {
		const html = renderToStaticMarkup(
			<Layout sidebar={<nav />} header={() => <div>页头</div>} aside={<>面板内容</>} asideOpen>
				<main>正文</main>
			</Layout>,
		);
		// 页头属于圆角区域：若被移出白底块或嵌回消息列，此断言失败。
		expect(html).toMatch(
			/<div[^>]*pb-2 pr-3 pt-3"><div[^>]*rounded-\[var\(--kit-radius-panel\)\][^>]*><div>页头<\/div><div[^>]*relative flex min-h-0 min-w-0 flex-1"/,
		);
	});

	it("移动端：面板走全屏覆盖层（Portal），静态标记中不出现内联右列", () => {
		isMobileMock.mockReturnValue(true);
		try {
			const html = renderToStaticMarkup(
				<Layout sidebar={<nav />} aside={<>面板内容</>} asideOpen>
					<main>正文</main>
				</Layout>,
			);
			expect(html).not.toContain("width:var(--kit-aside-width)");
			// Portal 内容不进 SSR 输出；未打开的覆盖层同样不渲染。
			expect(html).not.toContain("面板内容");
		} finally {
			isMobileMock.mockReturnValue(false);
		}
	});
});

describe("AsideToggle 面板开关", () => {
	it("展开与收起展示不同图标：展开态右向箭头，收起态左向箭头", async () => {
		const { AsideToggle } = await import("./index.tsx");
		const open = renderToStaticMarkup(
			<AsideToggle open onToggle={() => {}} openLabel="展开" closeLabel="收起" />,
		);
		const closed = renderToStaticMarkup(
			<AsideToggle open={false} onToggle={() => {}} openLabel="展开" closeLabel="收起" />,
		);
		expect(open).toContain("M13.3333 14.6667L14.6666 16.0001L13.3333 17.3334");
		expect(closed).toContain("M14.6667 14.6667L13.3334 16.0001L14.6667 17.3334");
		expect(open).not.toEqual(closed);
	});
});
