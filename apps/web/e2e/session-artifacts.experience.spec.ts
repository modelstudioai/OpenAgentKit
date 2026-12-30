import { expect, test } from "./fixtures.ts";
import { seedListedAgent } from "./helpers.ts";

/**
 * 面板的产物清单有两个来源：SSE 事件投影，以及 Provider Files 的 session 目录。
 * 真实 MA 里沙箱产出的文件只进后者、不进事件流，所以「不切会话、不重载页面也能看到新生成的文件」
 * 只能靠主动补取。这里把 Files-only 的产物延迟出现，验证两端都会自己把它并入面板。
 */
test("只在 Files 目录出现的产物无需刷新即进入面板", async ({ page, request, baseURL, isMobile }, info) => {
	await seedListedAgent(request);
	let calls = 0;
	let available = false;
	await page.route(
		(url) => /\/api\/kit\/sessions\/[^/]+\/artifacts$/.test(url.pathname),
		(route) => {
			calls += 1;
			// 打开移动面板会主动补取，只有第二轮开始后才能读到文件。
			if (!available) return route.fulfill({ json: { data: [] } });
			return route.fulfill({
				json: {
					data: [{ file_id: "file_late_pdf", filename: "迟到产物.pdf", content_type: "application/pdf", size: 1024 }],
				},
			});
		},
	);
	await page.goto(
		`${String(info.project.metadata.webUrl ?? baseURL)}/chat/e2e-agent?api=${encodeURIComponent(baseURL as string)}`,
	);
	const late = page.getByRole("button", { name: "打开 迟到产物.pdf", exact: true });
	const send = page.getByRole("button", { name: "发送", exact: true });

	await page.getByLabel("消息输入").fill("第一轮只讨论需求");
	await send.click();
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible({ timeout: 15_000 });
	await expect(send).toBeVisible({ timeout: 15_000 });
	if (isMobile) await page.getByRole("button", { name: "打开资源面板", exact: true }).click();
	await expect(page.locator("summary").filter({ hasText: "Agent 信息" }).first()).toBeVisible();
	await expect(page.locator("summary").filter({ hasText: "产物" })).toHaveCount(0);
	await expect(late).toHaveCount(0);
	if (isMobile) await page.getByRole("button", { name: "关闭资源面板", exact: true }).click();
	const initialCalls = calls;

	// 再走一轮：收尾补取到新的清单，新产物必须自己出现在面板里，页面不重载。
	await page.getByLabel("消息输入").fill("第二轮汇总反馈");
	available = true;
	await send.click();
	await expect.poll(() => calls).toBeGreaterThan(initialCalls);
	if (isMobile) await page.getByRole("button", { name: "打开资源面板", exact: true }).click();
	await expect(late).toBeVisible({ timeout: 15_000 });
	// 行尾下载按钮同批出现，说明它是可用的产物行，不只是文本渲染出来了。
	await expect(page.getByRole("button", { name: "下载 迟到产物.pdf", exact: true })).toBeVisible();
});

/**
 * 回合未结束也要实时更新：把会话停在「等待工具审批」——这是能稳定保持执行态的真实状态，
 * 不依赖拉长 mock 流或挂起 SSE。清单接口必须继续被补取，新产物在用户处理审批之前就出现在面板里。
 */
test("回合未结束（等待工具审批）时产物清单继续补取并进入面板", async ({ page, request, baseURL, isMobile }, info) => {
	await seedListedAgent(request);
	let calls = 0;
	await page.route(
		(url) => /\/api\/kit\/sessions\/[^/]+\/artifacts$/.test(url.pathname),
		(route) => {
			calls += 1;
			if (calls <= 1) return route.fulfill({ json: { data: [] } });
			return route.fulfill({
				json: {
					data: [{ file_id: "file_late_pdf", filename: "迟到产物.pdf", content_type: "application/pdf", size: 1024 }],
				},
			});
		},
	);
	await page.goto(
		`${String(info.project.metadata.webUrl ?? baseURL)}/chat/e2e-agent?api=${encodeURIComponent(baseURL as string)}`,
	);

	await page.getByLabel("消息输入").fill("approval artifact");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	// 停在待审批态：回合尚未结束，仍可停止。
	const approval = page.getByRole("region", { name: "工具审批 read_file", exact: true });
	await expect(approval).toBeVisible({ timeout: 15_000 });
	await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();

	const panel = page.getByRole("dialog", { name: "资源面板", exact: true });
	if (isMobile) {
		await page.getByRole("button", { name: "打开资源面板", exact: true }).click();
		await expect(panel).toBeVisible();
	}
	const file = (isMobile ? panel : page).getByRole("button", { name: "打开 迟到产物.pdf", exact: true });
	await expect(file).toBeVisible({ timeout: 12_000 });
	expect(calls).toBeGreaterThan(1);
	if (isMobile) {
		await panel.getByRole("button", { name: "关闭资源面板", exact: true }).click();
		await expect(panel).toBeHidden();
		await expect(approval).toBeVisible();
	}
});

test("下载产物遇到 Provider 鉴权失败时保留当前会话和草稿", async ({ page, request, baseURL, isMobile }, info) => {
	await seedListedAgent(request);
	const created = await request.post("/api/kit/sessions", { data: { agent_slug: "e2e-agent", title: "下载失败测试" } });
	expect(created.ok()).toBe(true);
	const { data } = await created.json();
	const sessionPath = `/api/kit/sessions/${data.session_id}`;
	const artifact = { file_id: "file_report", filename: "报告.txt", content_type: "text/plain" };
	await page.route(
		(url) => url.pathname === `${sessionPath}/artifacts`,
		(route) => route.fulfill({ json: { data: [artifact] } }),
	);
	await page.route(
		(url) => url.pathname === `/api/kit/files/${artifact.file_id}/download`,
		(route) =>
			route.fulfill({
				status: 502,
				json: {
					error: { code: "provider_error", message: "Provider 文件下载鉴权失败", retryable: false },
				},
			}),
	);
	const url = new URL(`/chat/e2e-agent/${data.session_id}`, String(info.project.metadata.webUrl ?? baseURL));
	if (baseURL) url.searchParams.set("api", baseURL);
	url.searchParams.set("lang", "zh-CN");
	await page.goto(url.href);
	const download = page.getByRole("button", { name: "下载 报告.txt", exact: true });
	const input = page.getByLabel("消息输入", { exact: true });
	const draft = "下载失败后仍要发送的草稿";
	await input.fill(draft);
	if (isMobile) await page.getByRole("button", { name: "打开资源面板", exact: true }).click();
	await expect(download).toBeVisible();

	let authChecks = 0;
	page.on("request", (req) => {
		if (new URL(req.url()).pathname === "/api/kit/auth/me") authChecks += 1;
	});
	await download.click();
	await expect(page.getByText("Provider 文件下载鉴权失败", { exact: true })).toBeVisible();
	if (isMobile) await page.getByRole("button", { name: "关闭资源面板", exact: true }).click();
	await expect(input).toHaveText(draft, { useInnerText: true });
	const [sent] = await Promise.all([
		page.waitForResponse((item) => new URL(item.url()).pathname === `${sessionPath}/messages` && item.status() === 202),
		page.getByRole("button", { name: "发送", exact: true }).click(),
	]);
	expect(sent.request().postDataJSON()).toMatchObject({ text: draft });
	expect(authChecks).toBe(0);
});

test("资源面板产物：首拉失败可重试，长列表末行可见，收起后保留分区偏好", async ({ page, request, isMobile }, info) => {
	await seedListedAgent(request);
	const created = await request.post("/api/kit/sessions", { data: { agent_slug: "e2e-agent", title: "资源面板验证" } });
	expect(created.ok()).toBe(true);
	const { data } = await created.json();
	const files = Array.from({ length: 500 }, (_, i) => ({
		file_id: `file_${i}`,
		filename: `渠道用户反馈汇总-${i + 1}.pdf`,
		content_type: "application/pdf",
	}));
	files[1] = { file_id: "file_1", filename: "资料包.zip", content_type: "application/zip" };
	files[2] = { file_id: "file_2", filename: "报告.html", content_type: "text/html" };
	let failed = true;
	await page.route(
		(url) => url.pathname === `/api/kit/sessions/${data.session_id}/artifacts`,
		(route) =>
			failed
				? route.fulfill({
						status: 503,
						json: { error: { code: "provider_error", message: "暂时不可用", retryable: true } },
					})
				: route.fulfill({ json: { data: files } }),
	);
	if (!isMobile) await page.setViewportSize({ width: 1280, height: 720 });
	await page.goto(`/chat/e2e-agent/${data.session_id}`);
	const show = page.getByRole("button", { name: "打开资源面板", exact: true });
	const hide = page.getByRole("button", { name: "关闭资源面板", exact: true });
	if (isMobile) await show.click();
	await expect(page.getByRole("status").filter({ hasText: "产物列表加载失败" })).toBeVisible();
	await expect(page.locator("summary").filter({ hasText: "产物" })).toHaveCount(0);
	failed = false;
	await page.getByRole("button", { name: "重试", exact: true }).click();
	const first = page.getByRole("button", { name: "打开 渠道用户反馈汇总-1.pdf", exact: true });
	await expect(first).toBeInViewport();
	await expect(page.getByRole("button", { name: "打开 资料包.zip", exact: true })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "下载 资料包.zip", exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "打开 报告.html", exact: true })).toHaveCount(
		info.project.name.startsWith("vue-") ? 0 : 1,
	);
	const section = page
		.locator("details")
		.filter({ has: page.locator("summary").filter({ hasText: "产物" }) })
		.first();
	const toggle = section.locator("summary").first();
	await toggle.click();
	await expect(first).toBeHidden();
	await hide.click();
	await expect(show).toBeVisible();
	await expect(first).toHaveCount(0);
	await show.click();
	await expect(toggle).toBeVisible();
	await expect(section).not.toHaveAttribute("open", "");
	await toggle.click();
	await expect(first).toBeInViewport();
	await expect.poll(() => section.getByRole("button", { name: /^打开 渠道用户反馈/ }).count()).toBeLessThan(50);
	await section.evaluate(async (element) => {
		await Promise.allSettled(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
	});
	await first.evaluate((element) => {
		let parent = element.parentElement;
		while (parent && getComputedStyle(parent).overflowY !== "auto") parent = parent.parentElement;
		if (!parent) throw new Error("未找到面板滚动区");
		parent.scrollTop = parent.scrollHeight;
	});
	await expect(page.getByRole("button", { name: "下载 渠道用户反馈汇总-500.pdf", exact: true })).toBeInViewport();
});
