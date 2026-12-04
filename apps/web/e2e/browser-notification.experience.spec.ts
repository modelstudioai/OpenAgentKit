import { expect, test } from "./fixtures.ts";
import { seedListedAgent } from "./helpers.ts";

type NotificationProbe = {
	permission: NotificationPermission;
	requests: number;
	shown: { title: string; body?: string; tag?: string }[];
	clockOffsetMs: number;
};

test("浏览器通知仅在运行超过五分钟的回合完成后展示", async ({ page, request }) => {
	const slug = `notify-${Date.now().toString(36)}`;
	const agentName = `通知助手 ${slug}`;
	await seedListedAgent(request, slug, agentName);
	await page.addInitScript(() => {
		const probe: NotificationProbe = { permission: "default", requests: 0, shown: [], clockOffsetMs: 0 };
		const now = performance.now.bind(performance);
		Object.defineProperty(performance, "now", { configurable: true, value: () => now() + probe.clockOffsetMs });
		class FakeNotification {
			static get permission() {
				return probe.permission;
			}
			static async requestPermission() {
				probe.requests += 1;
				probe.permission = "granted";
				return "granted" as NotificationPermission;
			}
			onclick: (() => void) | null = null;
			constructor(title: string, options?: NotificationOptions) {
				probe.shown.push({
					title,
					...(options?.body ? { body: options.body } : {}),
					...(options?.tag ? { tag: options.tag } : {}),
				});
			}
			close() {}
		}
		Object.defineProperty(window, "Notification", { configurable: true, value: FakeNotification });
		(window as unknown as { __notificationProbe: NotificationProbe }).__notificationProbe = probe;
	});

	await page.goto(`/?agent=${slug}&lang=zh-CN`);
	const input = page.getByLabel("消息输入", { exact: true });
	const send = page.getByRole("button", { name: "发送", exact: true });
	const status = page.locator("main header").getByRole("status");
	const replies = page.getByText(/mock gateway 的流式回答/);
	await input.fill("写一份报告");
	await send.click();
	await expect(page).toHaveURL(/session=/);
	await expect(replies).toHaveCount(1);
	await expect(status).toHaveText("空闲");

	const probe = () =>
		page.evaluate(() => (window as unknown as { __notificationProbe: NotificationProbe }).__notificationProbe);
	await expect.poll(async () => (await probe()).requests).toBe(1);
	expect((await probe()).shown).toHaveLength(0);

	// 保持第二轮处于运行态，推进浏览器计时后再让 Mock 返回正常完成事件。
	const releaseSend = Promise.withResolvers<void>();
	await page.route("**/api/kit/sessions/*/messages", async (route) => {
		if (route.request().method() !== "POST") return route.fallback();
		await releaseSend.promise;
		await route.continue();
	});
	try {
		await input.fill("再写一份报告");
		await send.click();
		await expect(status).toHaveText("生成中…");
		await page.evaluate(() => {
			(window as unknown as { __notificationProbe: NotificationProbe }).__notificationProbe.clockOffsetMs = 301_000;
		});
		expect((await probe()).shown).toHaveLength(0);
	} finally {
		releaseSend.resolve();
	}
	await expect(replies).toHaveCount(2);
	await expect(status).toHaveText("空闲");
	await expect.poll(async () => (await probe()).shown.length).toBe(1);

	const [notification] = (await probe()).shown;
	expect(notification?.title).toContain(agentName);
	expect(notification?.body).toBeTruthy();
	expect(notification?.tag).toBe(new URL(page.url()).searchParams.get("session"));
});
