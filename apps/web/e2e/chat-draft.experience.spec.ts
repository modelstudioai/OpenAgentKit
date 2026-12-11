import type { Page, Request, TestInfo } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { pageSessionId, seedListedAgent } from "./helpers.ts";

const agentSlug = "e2e-agent";
const createSessionPath = "/api/kit/sessions";
const sendMessagePath = /^\/api\/kit\/sessions\/[^/]+\/messages$/;

function sendsMessage(request: Request) {
	return request.method() === "POST" && sendMessagePath.test(new URL(request.url()).pathname);
}

function openExperience(page: Page, info: TestInfo, baseURL: string, pathname: string) {
	const url = new URL(pathname, String(info.project.metadata.webUrl ?? baseURL));
	url.searchParams.set("api", baseURL);
	url.searchParams.set("lang", "zh-CN");
	return page.goto(url.href);
}

test.beforeEach(async ({ request }) => {
	await seedListedAgent(request);
});

for (const phase of ["创建会话", "提交首条消息"] as const) {
	test(`新任务草稿：${phase}失败后从聊天输入框直接重试`, async ({ page, baseURL }, info) => {
		const path = phase === "创建会话" ? createSessionPath : sendMessagePath;
		const matchesPath = (url: URL) => (typeof path === "string" ? url.pathname === path : path.test(url.pathname));
		let rejected = false;
		await page.route(matchesPath, (route) => {
			if (rejected || route.request().method() !== "POST") return route.fallback();
			rejected = true;
			return route.fulfill({
				status: 409,
				json: { error: { code: "conflict", message: "请重新发送首条消息", retryable: false } },
			});
		});
		await openExperience(page, info, baseURL as string, "/");
		await page.getByTestId("agent-selector-trigger").click();
		await page.getByTestId(`agent-option-${agentSlug}`).click();
		const input = page.getByLabel("消息输入", { exact: true });
		const send = page.getByRole("button", { name: "发送", exact: true });
		const draft = "从新任务发送的原始草稿";
		await input.fill(draft);
		await Promise.all([
			page.waitForResponse(
				(response) =>
					response.status() === 409 && response.request().method() === "POST" && matchesPath(new URL(response.url())),
			),
			send.click(),
		]);
		await expect(page.getByRole("alert")).toContainText("消息发送失败");
		await expect(input).toHaveText(draft, { useInnerText: true });
		const previousSessionId = phase === "提交首条消息" ? pageSessionId(page) : null;
		if (previousSessionId === null) expect(new URL(page.url()).pathname).toBe(`/chat/${agentSlug}`);
		else expect(new URL(page.url()).pathname).toBe(`/chat/${agentSlug}/${previousSessionId}`);
		const [accepted] = await Promise.all([
			page.waitForResponse((response) => sendsMessage(response.request()) && response.ok()),
			send.click(),
		]);
		expect(accepted.request().postDataJSON()).toMatchObject({ text: draft });
		if (previousSessionId) expect(pageSessionId(page)).toBe(previousSessionId);
		await expect(input).toBeEmpty();
	});
}

test("已有会话草稿：上一条发送成功后可以继续发送请求期间输入的下一条", async ({ page, request, baseURL }, info) => {
	const created = await request.post(createSessionPath, { data: { agent_slug: agentSlug, title: "草稿回归会话" } });
	expect(created.ok()).toBe(true);
	const { data } = await created.json();
	const release = Promise.withResolvers<void>();
	await page.route(`**${createSessionPath}/${data.session_id}/messages`, async (route) => {
		if (route.request().method() === "POST") await release.promise;
		return route.fallback();
	});
	await openExperience(page, info, baseURL as string, `/chat/${agentSlug}/${data.session_id}`);
	const input = page.getByLabel("消息输入", { exact: true });
	const send = page.getByRole("button", { name: "发送", exact: true });
	const nextDraft = "等上一条回执时编辑的下一条草稿";
	await input.fill("先发出的上一条消息");
	const [pending] = await Promise.all([page.waitForRequest(sendsMessage), send.click()]);
	const response = page.waitForResponse((result) => result.request() === pending);
	try {
		await input.fill(nextDraft);
		await expect(input).toHaveText(nextDraft, { useInnerText: true });
	} finally {
		release.resolve();
	}
	expect((await response).ok()).toBe(true);
	await expect(page.getByText("发送中", { exact: true })).toHaveCount(0);
	await expect(input).toHaveText(nextDraft, { useInnerText: true });
	const [accepted] = await Promise.all([
		page.waitForResponse((result) => sendsMessage(result.request()) && result.ok()),
		send.click(),
	]);
	expect(accepted.request().postDataJSON()).toMatchObject({ text: nextDraft });
	await expect(input).toBeEmpty();
});
