import type { SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, test } from "./fixtures.ts";
import { seedListedAgent } from "./helpers.ts";

type NotificationProbe = {
	permission: NotificationPermission;
	requests: number;
	shown: { title: string; body?: string; tag?: string }[];
	clockOffsetMs: number;
	remoteFinish: { activeMs: number; status: "idle" | "terminated" } | null;
};

test("浏览器通知只提醒远端运行超过五分钟且正常完成的回合", async ({ page, request, baseURL }) => {
	const slug = `notify-${Date.now().toString(36)}`;
	const agentName = `通知助手 ${slug}`;
	await seedListedAgent(request, slug, agentName);
	await page.addInitScript(() => {
		const probe: NotificationProbe = {
			permission: "default",
			requests: 0,
			shown: [],
			clockOffsetMs: 0,
			remoteFinish: null,
		};
		const now = performance.now.bind(performance);
		Object.defineProperty(performance, "now", { configurable: true, value: () => now() + probe.clockOffsetMs });
		let runningAt = Number.NaN;
		const rewriteStatus = (line: string, data: string) => {
			const event = JSON.parse(data) as SessionEvent;
			if (event.type !== "session_status") return line;
			if (event.metadata?.status === "running") runningAt = Date.parse(event.created_at ?? "");
			if (event.metadata?.status !== "idle" || !probe.remoteFinish || !Number.isFinite(runningAt)) return line;
			event.created_at = new Date(runningAt + probe.remoteFinish.activeMs).toISOString();
			if (probe.remoteFinish.status === "terminated") event.metadata = { status: "terminated" };
			return `data: ${JSON.stringify(event)}`;
		};
		const fetchFromKit = window.fetch.bind(window);
		window.fetch = async (...args) => {
			const response = await fetchFromKit(...args);
			if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) return response;
			let partialFrame = "";
			const body = response.body
				.pipeThrough(new TextDecoderStream())
				.pipeThrough(
					new TransformStream<string, string>({
						transform(chunk, controller) {
							const frames = (partialFrame + chunk).split("\n\n");
							partialFrame = frames.pop() ?? "";
							for (const frame of frames) {
								const rewritten = frame.replace(/^data: (\{.+\})$/m, rewriteStatus);
								controller.enqueue(`${rewritten}\n\n`);
							}
						},
					}),
				)
				.pipeThrough(new TextEncoderStream());
			return new Response(body, { status: response.status, headers: response.headers });
		};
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

	const chatUrl = new URL("/", page.url());
	chatUrl.searchParams.set("agent", slug);
	chatUrl.searchParams.set("lang", "zh-CN");
	if (baseURL) chatUrl.searchParams.set("api", baseURL);
	await page.goto(chatUrl.href);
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

	// 请求尚未到达 Provider。推进浏览器计时后才放行，远端实际只执行一个短回合。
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
	expect((await probe()).shown).toHaveLength(0);

	// 用状态事件的时间戳表示远端运行超过五分钟，跳过实际等待。
	await page.evaluate(() => {
		(window as unknown as { __notificationProbe: NotificationProbe }).__notificationProbe.remoteFinish = {
			activeMs: 301_000,
			status: "idle",
		};
	});
	await input.fill("模拟远端长任务");
	await send.click();
	await expect(replies).toHaveCount(3);
	await expect.poll(async () => (await probe()).shown.length).toBe(1);

	const [notification] = (await probe()).shown;
	expect(notification?.title).toContain(agentName);
	expect(notification?.body).toBeTruthy();
	expect(notification?.tag).toBe(new URL(page.url()).searchParams.get("session"));

	await page.evaluate(() => {
		(window as unknown as { __notificationProbe: NotificationProbe }).__notificationProbe.remoteFinish = {
			activeMs: 301_000,
			status: "terminated",
		};
	});
	await input.fill("模拟远端终止");
	await send.click();
	await expect(replies).toHaveCount(4);
	await expect(status).toHaveText("空闲");
	expect((await probe()).shown).toHaveLength(1);
});
