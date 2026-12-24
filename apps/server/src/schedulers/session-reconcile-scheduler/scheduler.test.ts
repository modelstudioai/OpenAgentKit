import { describe, expect, it } from "vitest";
import type { SessionReconcileConfig } from "../../config.ts";
import { SessionReconcileScheduler } from "./index.ts";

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

function deferred() {
	let resolve: () => void = () => undefined;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("核对定时器", () => {
	it("窗口内启动会立刻跑；上一轮未结束时忽略重叠触发", async () => {
		const gate = deferred();
		let runs = 0;
		const scheduler = new SessionReconcileScheduler({
			config,
			now: () => new Date("2026-12-23T16:30:00.000Z"),
			reconcile: {
				stop() {},
				async runWindow() {
					runs += 1;
					await gate.promise;
				},
			},
		});
		await scheduler.start();
		scheduler.trigger();
		expect(runs).toBe(1);
		gate.resolve();
		await scheduler.stop();
	});

	it("错过整窗时启动不补跑", async () => {
		let runs = 0;
		const scheduler = new SessionReconcileScheduler({
			config,
			now: () => new Date("2026-12-23T23:00:00.000Z"),
			reconcile: {
				stop() {},
				async runWindow() {
					runs += 1;
				},
			},
		});
		await scheduler.start();
		await scheduler.stop();
		expect(runs).toBe(0);
	});
});
