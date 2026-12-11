import { expect, test } from "./fixtures.ts";
import { seedListedAgent } from "./helpers.ts";

for (const { name, draft, expectedText } of [
	{ name: "正文末尾无空格", draft: "帮我调研", expectedText: "帮我调研 /research" },
	{ name: "正文末尾已有空格", draft: "帮我调研 ", expectedText: "帮我调研 /research" },
	{ name: "空草稿", draft: "", expectedText: "/research" },
]) {
	test(`从添加菜单选技能：${name}时随消息发送`, async ({ page, request, baseURL }, info) => {
		await seedListedAgent(request);
		const url = new URL("/chat/e2e-agent", String(info.project.metadata.webUrl ?? baseURL));
		if (baseURL) url.searchParams.set("api", baseURL);
		url.searchParams.set("lang", "zh-CN");
		await page.goto(url.href);

		const input = page.getByLabel("消息输入", { exact: true });
		await input.fill(draft);
		await page.getByRole("button", { name: "添加", exact: true }).click();
		await page.getByRole("menuitem", { name: "技能", exact: true }).click();
		await page.getByRole("menuitemcheckbox", { name: /^research/ }).click();
		const [accepted] = await Promise.all([
			page.waitForResponse(
				(response) =>
					response.status() === 202 && /\/api\/kit\/sessions\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
			),
			page.getByRole("button", { name: "发送", exact: true }).click(),
		]);
		expect(accepted.request().postDataJSON()).toMatchObject({ text: expectedText, skills: ["research"] });
	});
}
