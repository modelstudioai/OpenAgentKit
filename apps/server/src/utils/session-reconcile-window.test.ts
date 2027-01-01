import { describe, expect, it } from "vitest";
import type { SessionReconcileConfig } from "../config.ts";
import { reconcileWindow } from "./session-reconcile-window.ts";

const config: SessionReconcileConfig = {
	enabled: true,
	timeZone: "Asia/Shanghai",
	startAt: "00:00",
	restAt: "04:00",
	until: "06:00",
	concurrency: 50,
	startHour: 0,
	startMinute: 0,
};

describe("核对窗口", () => {
	it("按配置时区判断窗口，并把最近用过下界设为开始时刻往前 24 小时", () => {
		const inside = reconcileWindow(new Date("2026-12-23T16:30:00.000Z"), config);
		expect(inside.inWindow).toBe(true);
		expect(inside.windowStartedAt).toBe("2026-12-23T16:00:00.000Z");
		expect(inside.recentSince).toBe("2026-12-22T16:00:00.000Z");
		expect(reconcileWindow(new Date("2026-12-23T22:00:00.000Z"), config).inWindow).toBe(false);
		expect(reconcileWindow(new Date("2026-12-23T22:00:00.000Z"), config).afterUntil).toBe(true);
	});
});
