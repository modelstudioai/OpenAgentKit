import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { resolvePlacement, resolveTransform, Tooltip } from "./index.tsx";

describe("Tooltip", () => {
	// 气泡走 portal 且初始关闭：SSR 只渲染触发器本体（className 透传，截断类由调用方放这里），
	// 不出现气泡内容或 role；溢出检测依赖真实布局，行为归浏览器验证。
	it("SSR 渲染触发器并透传 className，不渲染气泡", () => {
		const html = renderToStaticMarkup(
			<Tooltip className="block truncate" content="完整标题" overflowOnly>
				截断的标题
			</Tooltip>,
		);
		expect(html).toContain("block truncate");
		expect(html).toContain("截断的标题");
		expect(html).not.toContain("完整标题");
		expect(html).not.toContain("role=");
	});
});

// 摆位碰撞检测：贴边触发器（侧栏行、锚点栏）不得把气泡推出视口（历史缺陷：tooltip 左缘被裁）。
// 碰撞夹回后气泡整体平移，箭头中心保持对准触发器中线（arrowOffset），只夹进气泡直边范围。
describe("resolveTransform", () => {
	it("top 摆位左缘越界时夹回安全边距，箭头保持对准触发器", () => {
		// 居中位 120 - 400/2 = -80 → 夹到 8；top 100 - 40 - 12 = 48 → y = -52；箭头 = 120 - 8 = 112
		expect(resolveTransform("top", { left: 120, top: 100 }, 400, 40, 1024, 768)).toEqual({
			transform: "translate(-112px, -52px)",
			arrowOffset: 112,
		});
	});

	it("空间充足时保持居中摆位", () => {
		expect(resolveTransform("top", { left: 300, top: 100 }, 200, 40, 1024, 768)).toEqual({
			transform: "translate(-100px, -52px)",
			arrowOffset: 100,
		});
	});

	it("left 摆位贴左触发器时夹回安全边距", () => {
		// 20 - 200 - 12 = -192 → 夹到 8；箭头 = 100 - 80 = 20
		expect(resolveTransform("left", { left: 20, top: 100 }, 200, 40, 1024, 768)).toEqual({
			transform: "translate(-12px, -20px)",
			arrowOffset: 20,
		});
	});

	it("视口装不下气泡时保住右缘不整块消失", () => {
		// 上限侧 300 - 8 - 400 < 边距 → 取上限侧，右缘停在 292；箭头 = 150 + 108 = 258
		expect(resolveTransform("top", { left: 150, top: 100 }, 400, 40, 300, 768)).toEqual({
			transform: "translate(-258px, -52px)",
			arrowOffset: 258,
		});
	});

	it("right 摆位触发器贴近视口底缘时气泡上移贴底，箭头仍对准触发器", () => {
		// 理想 top 480 - 150 = 330 → 夹到 500 - 8 - 300 = 192（底缘距视口 8px）；
		// 箭头理想 480 - 192 = 288 → 夹进 [16, 284] 停在 284
		expect(resolveTransform("right", { left: 100, top: 480 }, 200, 300, 1024, 500)).toEqual({
			transform: "translate(12px, -288px)",
			arrowOffset: 284,
		});
	});

	it("气泡极窄时箭头内缩下限生效，不骑到圆角上", () => {
		// 宽 40：夹回后箭头理想偏移 20 - 8 = 12 → 内缩下限 16 生效
		expect(resolveTransform("top", { left: 20, top: 100 }, 40, 40, 1024, 768)).toEqual({
			transform: "translate(-12px, -52px)",
			arrowOffset: 16,
		});
	});
});

// 翻转时预留箭头间隙，坐标原点保持为首选方向的锚点。
describe("resolvePlacement", () => {
	const trigger = { left: 500, top: 40, right: 540, bottom: 72, width: 40, height: 32 };

	it("top 摆位夹回后压住触发器时翻转到 bottom，气泡不与触发器相交", () => {
		// top：理想 top 40-48-12 = -20 → 夹到 8，气泡 y 8..56 压住触发器 y 40..72 → 翻转；
		// bottom：锚点 (520,72)，top 84，dx = 420-520 = -100，dy = 84-40 = 44
		expect(resolvePlacement("top", trigger, 200, 48, 1024, 500)).toEqual({
			side: "bottom",
			transform: "translate(-100px, 44px)",
			arrowOffset: 100,
		});
	});

	it("主体能放下但箭头压住触发器时翻转，刚好有完整间距时不翻转", () => {
		// 上方可用空间为 40 - 8 = 32，28px 的气泡只给箭头留下 4px。
		expect(resolvePlacement("top", trigger, 200, 28, 1024, 500).side).toBe("bottom");
		expect(resolvePlacement("top", trigger, 200, 20, 1024, 500).side).toBe("top");
	});

	it("对侧也放不下时维持请求方位", () => {
		// 视口高 120，气泡高 100：bottom 夹到 y 12..112 仍压住触发器 → 维持 top（y 8..108）
		expect(resolvePlacement("top", trigger, 200, 100, 1024, 120)).toEqual({
			side: "top",
			transform: "translate(-100px, -32px)",
			arrowOffset: 100,
		});
	});

	it("空间充足时不翻转，摆位与 resolveTransform 一致", () => {
		const mid = { left: 500, top: 300, right: 540, bottom: 332, width: 40, height: 32 };
		expect(resolvePlacement("top", mid, 200, 48, 1024, 768)).toEqual({
			side: "top",
			transform: "translate(-100px, -60px)",
			arrowOffset: 100,
		});
		expect(resolveTransform("top", { left: 520, top: 300 }, 200, 48, 1024, 768)).toEqual({
			transform: "translate(-100px, -60px)",
			arrowOffset: 100,
		});
	});
});
