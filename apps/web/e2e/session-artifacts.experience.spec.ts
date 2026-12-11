import { expect, test } from "./fixtures.ts";
import { seedListedAgent } from "./helpers.ts";

/**
 * 面板的产物清单有两个来源：SSE 事件投影，以及 Provider Files 的 session 目录。
 * 真实 MA 里沙箱产出的文件只进后者、不进事件流，所以「不切会话、不重载页面也能看到新生成的文件」
 * 只能靠主动补取。这里把 Files-only 的产物延迟出现，验证两端都会自己把它并入面板。
 */
test("只在 Files 目录出现的产物无需刷新即进入面板", async ({ page, request, baseURL }, info) => {
	await seedListedAgent(request);
	let calls = 0;
	await page.route(
		(url) => /\/api\/kit\/sessions\/[^/]+\/artifacts$/.test(url.pathname),
		(route) => {
			calls += 1;
			// 前两次（进会话 + 首轮收尾）都没有产物，第三次起才“出现”文件。
			if (calls <= 2) return route.fulfill({ json: { data: [] } });
			return route.fulfill({
				json: {
					data: [{ file_id: "file_late_pdf", filename: "迟到产物.pdf", content_type: "application/pdf", size: 1024 }],
				},
			});
		},
	);
	await page.goto(
		`${String(info.project.metadata.webUrl)}/chat/e2e-agent?api=${encodeURIComponent(baseURL as string)}`,
	);
	const late = page.getByRole("button", { name: "打开 迟到产物.pdf", exact: true });
	const send = page.getByRole("button", { name: "发送", exact: true });

	await page.getByLabel("消息输入").fill("第一轮不产出文件");
	await send.click();
	await expect(page.getByText(/mock gateway 的流式回答/).first()).toBeVisible({ timeout: 15_000 });
	await expect(send).toBeVisible({ timeout: 15_000 });
	await expect(late).toHaveCount(0);

	// 再走一轮：收尾补取到新的清单，新产物必须自己出现在面板里，页面不重载。
	await page.getByLabel("消息输入").fill("第二轮之后文件才可见");
	await send.click();
	await expect(late).toBeVisible({ timeout: 15_000 });
	// 行尾下载按钮同批出现，说明它是可用的产物行，不只是文本渲染出来了。
	await expect(page.getByRole("button", { name: "下载 迟到产物.pdf", exact: true })).toBeVisible();
});

/**
 * 回合未结束也要实时更新：把会话停在「等待工具审批」——这是能稳定保持执行态的真实状态，
 * 不依赖拉长 mock 流或挂起 SSE。清单接口必须继续被补取，新产物在用户处理审批之前就出现在面板里。
 */
test("回合未结束（等待工具审批）时产物清单继续补取并进入面板", async ({ page, request, baseURL }, info) => {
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
		`${String(info.project.metadata.webUrl)}/chat/e2e-agent?api=${encodeURIComponent(baseURL as string)}`,
	);

	await page.getByLabel("消息输入").fill("approval artifact");
	await page.getByRole("button", { name: "发送", exact: true }).click();
	// 停在待审批态：回合尚未结束，仍可停止。
	await expect(page.getByRole("region", { name: "工具审批 read_file", exact: true })).toBeVisible({ timeout: 15_000 });
	await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();

	await expect(page.getByRole("button", { name: "打开 迟到产物.pdf", exact: true })).toBeVisible({ timeout: 12_000 });
	expect(calls).toBeGreaterThan(1);
});

test("下载产物遇到 Provider 鉴权失败时保留当前会话和草稿", async ({ page, request, baseURL }, info) => {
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
	await expect(download).toBeVisible();
	const input = page.getByLabel("消息输入", { exact: true });
	const draft = "下载失败后仍要发送的草稿";
	await input.fill(draft);

	let authChecks = 0;
	page.on("request", (req) => {
		if (new URL(req.url()).pathname === "/api/kit/auth/me") authChecks += 1;
	});
	await download.click();
	await expect(page.getByText("Provider 文件下载鉴权失败", { exact: true })).toBeVisible();
	await expect(input).toHaveText(draft, { useInnerText: true });
	const [sent] = await Promise.all([
		page.waitForResponse((item) => new URL(item.url()).pathname === `${sessionPath}/messages` && item.status() === 202),
		page.getByRole("button", { name: "发送", exact: true }).click(),
	]);
	expect(sent.request().postDataJSON()).toMatchObject({ text: draft });
	expect(authChecks).toBe(0);
});
