import { describe, expect, it } from "vitest";
import { canPreviewArtifact } from "./index.ts";

describe("产物预览门控", () => {
	it("只放行新窗口与 HTML 沙箱能承接的类型", () => {
		expect(canPreviewArtifact("报告.pdf")).toBe(true);
		expect(canPreviewArtifact("截图.png")).toBe(true);
		expect(canPreviewArtifact("说明.txt")).toBe(true);
		expect(canPreviewArtifact("页面.html")).toBe(true);
		expect(canPreviewArtifact("页面.xhtml", "application/xhtml+xml")).toBe(true);
	});

	it("PPTX 等不可预览类型隐藏预览入口", () => {
		expect(canPreviewArtifact("简单示例.pptx")).toBe(false);
		expect(
			canPreviewArtifact("简单示例", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
		).toBe(false);
		expect(canPreviewArtifact("demo.xyz")).toBe(false);
	});
});
