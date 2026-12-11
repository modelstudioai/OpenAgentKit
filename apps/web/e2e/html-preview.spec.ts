import type { Request } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { seedListedAgent } from "./helpers.ts";

const agentSlug = "e2e-agent";

for (const phase of ["已加载", "加载中"] as const) {
	test(`切换会话时清理${phase}的 HTML 预览`, async ({ page, request, baseURL }, info) => {
		await seedListedAgent(request);
		const sessions = await Promise.all(
			["A", "B"].map(async (label) => {
				const title = `预览测试会话 ${label}`;
				const created = await request.post("/api/kit/sessions", { data: { agent_slug: agentSlug, title } });
				expect(created.ok()).toBe(true);
				const { data } = await created.json();
				return {
					id: String(data.session_id),
					title,
					artifact: { file_id: `file_preview_${label}`, filename: `preview-${label}.html`, content_type: "text/html" },
				};
			}),
		);
		const [source, target] = sessions;
		const release = Promise.withResolvers<void>();
		const pending = phase === "加载中";
		const isSourceDownload = (request: Request) =>
			new URL(request.url()).pathname === `/api/kit/files/${source.artifact.file_id}/download`;
		for (const { id, title, artifact } of sessions) {
			await page.route(
				(url) => url.pathname === `/api/kit/sessions/${id}/artifacts`,
				(route) => route.fulfill({ json: { data: [artifact] } }),
			);
			await page.route(
				(url) => url.pathname === `/api/kit/files/${artifact.file_id}/download`,
				async (route) => {
					expect(new URL(route.request().url()).searchParams.get("session_id")).toBe(id);
					if (pending && id === source.id) await release.promise;
					await route.fulfill({ contentType: "text/html", body: `<main>${title}的 HTML 内容</main>` });
				},
			);
		}
		const downloads: string[] = [];
		page.on("download", (download) => downloads.push(download.suggestedFilename()));
		const url = new URL(`/chat/${agentSlug}/${source.id}`, String(info.project.metadata.webUrl ?? baseURL));
		url.searchParams.set("lang", "zh-CN");
		if (baseURL) url.searchParams.set("api", baseURL);
		await page.goto(url.href);

		const sourcePreview = page.getByRole("region", { name: `网页预览：${source.artifact.filename}` });
		const openSource = page.getByRole("button", { name: `打开 ${source.artifact.filename}`, exact: true });
		try {
			await Promise.all([page.waitForRequest(isSourceDownload), openSource.click()]);
			await expect(sourcePreview).toBeVisible();
			if (pending) await expect(sourcePreview.getByText("正在加载预览…")).toBeVisible();
			else
				await expect(
					sourcePreview
						.getByTitle(`${source.artifact.filename} 预览`)
						.contentFrame()
						.getByText(`${source.title}的 HTML 内容`),
				).toBeVisible();

			const targetRow = page.getByTestId("recent-sessions").getByRole("button", { name: target.title, exact: true });
			if (pending) {
				const [cancelled] = await Promise.all([
					page.waitForEvent("requestfailed", { predicate: isSourceDownload, timeout: 8000 }),
					targetRow.click(),
				]);
				expect(cancelled.failure()?.errorText).toBe("net::ERR_ABORTED");
			} else {
				await targetRow.click();
			}
		} finally {
			release.resolve();
		}

		await expect(page).toHaveURL(new RegExp(`/chat/${agentSlug}/${target.id}(?:\\?|$)`));
		await expect(sourcePreview).toHaveCount(0);
		await page.getByRole("button", { name: `打开 ${target.artifact.filename}`, exact: true }).click();
		await expect(
			page.getByTitle(`${target.artifact.filename} 预览`).contentFrame().getByText(`${target.title}的 HTML 内容`),
		).toBeVisible();
		await expect(sourcePreview).toHaveCount(0);
		await expect(page.getByText("预览加载失败，请稍后重试", { exact: true })).toHaveCount(0);
		expect(downloads).toEqual([]);
	});
}
