import { describe, expect, it } from "vitest";
import { MCP_INPUT_PREFIX, mcpInputMarkerRanges } from "./mcp-directive.ts";
import { skillInputMarkerRanges as skillMarkerRanges } from "./skill-directive.ts";

describe("mcpInputMarkerRanges", () => {
	it("产出标记名与 @name 本体位置（不含尾随空格），按出现顺序", () => {
		const text = "先 @高德地图 再 @Code_Review.1";
		expect(mcpInputMarkerRanges(text, ["高德地图", "Code_Review.1"])).toEqual([
			{ name: "高德地图", start: 2, end: 7 },
			{ name: "Code_Review.1", start: 10, end: 24 },
		]);
	});

	it("词中出现、邮箱形态与未知名不产出标记", () => {
		expect(mcpInputMarkerRanges("asd@mcp 与 user@mcp 和 @ghost", ["mcp"])).toEqual([]);
	});

	it("空名单或空文本返回空数组", () => {
		expect(mcpInputMarkerRanges("@mcp", [])).toEqual([]);
		expect(mcpInputMarkerRanges("", ["mcp"])).toEqual([]);
	});

	it("与技能标记同文本共存，互不干扰", () => {
		const text = "/animate 和 @mcp 一起";
		expect(skillMarkerRanges(text, ["animate"])).toEqual([{ name: "animate", start: 0, end: 8 }]);
		expect(mcpInputMarkerRanges(text, ["mcp"])).toEqual([{ name: "mcp", start: 11, end: 15 }]);
	});

	it("导出的前缀常量为 @", () => {
		expect(MCP_INPUT_PREFIX).toBe("@");
	});
});
