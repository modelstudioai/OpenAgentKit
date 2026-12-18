import { describe, expect, it } from "vitest";
import { formatDuration } from "./duration.ts";

describe("执行耗时格式化", () => {
	it("不足 1 分钟按秒保留一位小数，不再出现「0s」", () => {
		expect(formatDuration(0)).toBe("0.0s");
		expect(formatDuration(102)).toBe("0.1s");
		expect(formatDuration(400)).toBe("0.4s");
		expect(formatDuration(999)).toBe("1.0s");
		expect(formatDuration(1024)).toBe("1.0s");
		expect(formatDuration(4000)).toBe("4.0s");
		expect(formatDuration(8400)).toBe("8.4s");
		expect(formatDuration(59_999)).toBe("1m");
	});

	it("分钟/小时/天逐级换算，并带上下一位", () => {
		expect(formatDuration(60_000)).toBe("1m");
		expect(formatDuration(35 * 60_000)).toBe("35m");
		expect(formatDuration(60 * 60_000)).toBe("1h0m");
		expect(formatDuration((60 + 5) * 60_000)).toBe("1h5m");
		expect(formatDuration(24 * 60 * 60_000)).toBe("1d0h");
		expect(formatDuration((48 + 2) * 60 * 60_000)).toBe("2d2h");
	});

	it("负数按 0.0s 兜底", () => {
		expect(formatDuration(-500)).toBe("0.0s");
	});
});
