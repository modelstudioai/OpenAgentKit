import { createKitClient } from "@openagentkit/sdk/providers/kit";
import { createSessionDirectory, createSessionSearch } from "@openagentkit/sdk/sessions";
import i18n from "i18next";
import { expect, it, onTestFinished, vi } from "vitest";
import en from "./locales/en/layout.ts";
import zh from "./locales/zh-CN/layout.ts";
import { resolveSessionLoadError } from "./server-error.ts";

it("目录、最近、搜索和翻页使用本地文案，保留 SDK 的具体错误详情", async () => {
	await i18n.init({ lng: "en", resources: { en: { layout: en }, "zh-CN": { layout: zh } } });
	const t = i18n.getFixedT(null, "layout");
	const fetchImpl = vi.fn<typeof fetch>(async () => {
		throw new Error("offline");
	});
	const client = createKitClient({ baseUrl: "https://kit.example", fetchImpl });
	const directory = createSessionDirectory(client);
	const search = createSessionSearch(client, 0);
	vi.useFakeTimers();
	onTestFinished(() => {
		directory.dispose();
		search.dispose();
		vi.useRealTimers();
	});
	directory.start();
	search.setQuery("sales");
	await vi.advanceTimersByTimeAsync(0);
	expect(resolveSessionLoadError(directory.getSnapshot().error, t)).toBe(en.errors.sessionHistory);
	expect(resolveSessionLoadError(directory.getSnapshot().recent.error, t)).toBe(en.errors.sessionRecent);
	expect(resolveSessionLoadError(search.getSnapshot().error, t)).toBe(en.errors.sessionSearch);
	fetchImpl.mockResolvedValueOnce(
		Response.json({
			data: [{ session_id: "first", agent_slug: "sales", created_at: "2026-01-01T00:00:00Z" }],
			next_page_token: "next",
		}),
	);
	search.retry();
	await vi.advanceTimersByTimeAsync(0);
	search.loadMore();
	await vi.advanceTimersByTimeAsync(0);
	const more = search.getSnapshot().error;
	expect(resolveSessionLoadError(more, t)).toBe(en.errors.sessionMore);
	const detail = `${more} (request 42)`;
	expect(resolveSessionLoadError(detail, t)).toBe(detail);
	await i18n.changeLanguage("zh-CN");
	expect(resolveSessionLoadError(more, t)).toBe(zh.errors.sessionMore);
});
