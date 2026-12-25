import { describe, expect, it } from "vitest";
import { resolvePlacement, resolveTransform } from "./index.ts";

describe("Tooltip 摆位", () => {
	it("顶部居中对齐锚点，箭头随锚点偏移", () => {
		expect(resolveTransform("top", { left: 200, top: 100 }, 80, 40, 800, 600)).toEqual({
			transform: "translate(-40px, -52px)",
			arrowOffset: 40,
		});
	});

	it("贴左边缘时夹回安全区，箭头保持对准触发器", () => {
		expect(resolveTransform("left", { left: 10, top: 300 }, 100, 40, 800, 600)).toEqual({
			transform: "translate(-2px, -20px)",
			arrowOffset: 20,
		});
	});

	it("触发器贴近视口底缘时气泡上移贴底，箭头仍对准触发器", () => {
		// 理想 top 520 - 120 = 400 → 夹到 600 - 8 - 240 = 352（底缘距视口 8px）；
		// 箭头理想 520 - 352 = 168 → 在直边范围内保持对准
		expect(resolveTransform("right", { left: 100, top: 520 }, 160, 240, 800, 600)).toEqual({
			transform: "translate(12px, -168px)",
			arrowOffset: 168,
		});
	});

	it("气泡极窄时箭头内缩下限生效，不骑到圆角上", () => {
		// 宽 40：夹回后箭头理想偏移 20 - 8 = 12 → 内缩下限 16 生效
		expect(resolveTransform("top", { left: 20, top: 100 }, 40, 40, 800, 600)).toEqual({
			transform: "translate(-12px, -52px)",
			arrowOffset: 16,
		});
	});
});

// 翻转时预留箭头间隙，坐标原点保持为首选方向的锚点。
describe("resolvePlacement", () => {
	const trigger = { left: 500, top: 40, right: 540, bottom: 72, width: 40, height: 32 };

	it("top 摆位夹回后压住触发器时翻转到 bottom", () => {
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
});
