import { describe, expect, it } from "vitest";
import { resolveTransform } from "./index.ts";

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
