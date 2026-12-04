import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createTurnCompletionTracker,
	requestCompletionNotificationPermission,
	showCompletionNotification,
} from "./browser-notifications.ts";

describe("会话完成通知的运行时长", () => {
	afterEach(() => vi.restoreAllMocks());

	it.each([
		[299_999, false],
		[300_000, false],
		[300_001, true],
	])("运行 %i 毫秒后正常完成，通知为 %s", (elapsedMs, shouldNotify) => {
		const clock = vi.spyOn(performance, "now").mockReturnValue(0);
		const observe = createTurnCompletionTracker();
		observe("session-1", "running");
		clock.mockReturnValue(elapsedMs);
		expect(observe("session-1", "running").shouldNotify).toBe(false);
		expect(observe("session-1", "idle")).toMatchObject({ completed: true, shouldNotify });
		expect(observe("session-1", "idle").shouldNotify).toBe(false);
	});

	it.each([
		[179_999, false],
		[180_001, true],
	])("等待审批后再运行 %i 毫秒，通知为 %s", (resumedMs, shouldNotify) => {
		const clock = vi.spyOn(performance, "now").mockReturnValue(0);
		const observe = createTurnCompletionTracker();
		observe("session-1", "running");
		clock.mockReturnValue(120_000);
		observe("session-1", "requires_action");
		clock.mockReturnValue(720_000);
		observe("session-1", "running");
		clock.mockReturnValue(720_000 + resumedMs);
		expect(observe("session-1", "idle")).toMatchObject({ completed: true, shouldNotify });
	});

	it("切换会话后重新计时，停止后的 idle 不算完成", () => {
		const clock = vi.spyOn(performance, "now").mockReturnValue(0);
		const observe = createTurnCompletionTracker();
		observe("session-1", "running");
		clock.mockReturnValue(600_000);
		observe("session-2", "running");
		clock.mockReturnValue(600_001);
		expect(observe("session-2", "idle")).toMatchObject({ completed: true, shouldNotify: false });

		observe("session-2", "running");
		clock.mockReturnValue(1_200_000);
		observe("session-2", "stopping");
		expect(observe("session-2", "idle")).toMatchObject({ completed: false, shouldNotify: false });
	});
});

class FakeNotification {
	static permission: NotificationPermission = "default";
	static requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
		FakeNotification.permission = "granted";
		return "granted";
	});
	static instances: FakeNotification[] = [];

	onclick: ((event: Event) => void) | null = null;
	close = vi.fn();
	constructor(
		readonly title: string,
		readonly options?: NotificationOptions,
	) {
		FakeNotification.instances.push(this);
	}
}

function stubBrowser(permission: NotificationPermission = "default") {
	FakeNotification.permission = permission;
	const focus = vi.fn();
	vi.stubGlobal("window", {
		Notification: FakeNotification as unknown as typeof Notification,
		focus,
	});
	return focus;
}

describe("浏览器完成通知", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		FakeNotification.permission = "default";
		FakeNotification.requestPermission.mockClear();
		FakeNotification.instances = [];
	});

	it("没有 Notification API 时申请与展示都静默降级", async () => {
		vi.stubGlobal("window", {});
		await expect(requestCompletionNotificationPermission()).resolves.toBe(false);
		expect(showCompletionNotification({ title: "已完成", body: "查看结果", tag: "session-1" })).toBe(false);
	});

	it("在用户手势内申请权限，并发发送只触发一次申请", async () => {
		stubBrowser();
		await expect(
			Promise.all([requestCompletionNotificationPermission(), requestCompletionNotificationPermission()]),
		).resolves.toEqual([true, true]);
		expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
	});

	it("已授权时构造通知，点击后聚焦页面并关闭通知", async () => {
		const focus = stubBrowser("granted");
		expect(
			showCompletionNotification({
				title: "E2E 助手已完成回复",
				body: "点击返回对话查看结果。",
				tag: "session-1",
				icon: "/brand/logo.svg",
			}),
		).toBe(true);
		expect(FakeNotification.instances).toHaveLength(1);
		expect(FakeNotification.instances[0]).toMatchObject({
			title: "E2E 助手已完成回复",
			options: {
				body: "点击返回对话查看结果。",
				tag: "session-1",
				icon: "/brand/logo.svg",
			},
		});
		await expect(requestCompletionNotificationPermission()).resolves.toBe(true);
		expect(FakeNotification.requestPermission).not.toHaveBeenCalled();

		FakeNotification.instances[0]?.onclick?.({} as Event);
		expect(focus).toHaveBeenCalledTimes(1);
		expect(FakeNotification.instances[0]?.close).toHaveBeenCalledTimes(1);
	});

	it("权限被拒绝或申请失败时不展示通知", async () => {
		stubBrowser("denied");
		await expect(requestCompletionNotificationPermission()).resolves.toBe(false);
		expect(showCompletionNotification({ title: "已完成", body: "查看结果", tag: "session-1" })).toBe(false);
		expect(FakeNotification.instances).toHaveLength(0);

		FakeNotification.permission = "default";
		FakeNotification.requestPermission.mockRejectedValueOnce(new Error("blocked"));
		await expect(requestCompletionNotificationPermission()).resolves.toBe(false);
	});
});
