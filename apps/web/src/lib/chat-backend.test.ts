import { PROTOCOL_VERSION, PROTOCOL_VERSION_HEADER } from "@openagentkit/sdk/protocol";
import { createRequest } from "@openagentkit/sdk/request";
import { describe, expect, it, vi } from "vitest";
import { createExampleChatProvider } from "./chat-backend.ts";

function fixture() {
	const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ data: [] }));
	const provider = createExampleChatProvider(createRequest({ baseUrl: "https://kit.example", fetchImpl }));
	return { fetchImpl, provider };
}

describe("Kit 会话同步适配", () => {
	it("分页补拉保留时间下界，时间缺失时兼容 after_id", async () => {
		const { fetchImpl, provider } = fixture();
		const createdAtGte = "2026-12-15T10:00:00.003+08:00";
		const options = { createdAtGte, afterId: "evt", limit: 100 };
		await provider.listEvents("s/1", options);
		await provider.listEvents("s/1", { ...options, pageToken: "next/+" });
		await provider.listEvents("s/1", { afterId: "evt" });
		const queries = fetchImpl.mock.calls.map(([input]) => {
			const url = new URL(String(input));
			expect(url.pathname).toBe("/api/kit/sessions/s%2F1/events");
			return Object.fromEntries(url.searchParams);
		});
		expect(queries).toEqual([
			{ limit: "100", "created_at[gte]": createdAtGte },
			{ limit: "100", "created_at[gte]": createdAtGte, page_token: "next/+" },
			{ after_id: "evt" },
		]);
	});

	it("状态核对使用会话详情的 remote_status，透传取消信号和协议版本", async () => {
		const { fetchImpl, provider } = fixture();
		const { signal } = new AbortController();
		fetchImpl
			.mockResolvedValueOnce(Response.json({ data: { remote_status: "running", status: "idle" } }))
			.mockResolvedValueOnce(Response.json({ data: { status: "idle" } }));
		await expect(provider.readRemoteStatus("s/1", signal)).resolves.toBe("running");
		await expect(provider.readRemoteStatus("s/1", signal)).resolves.toBeUndefined();
		const [url, init] = fetchImpl.mock.calls[0]!;
		expect(url).toBe("https://kit.example/api/kit/sessions/s%2F1");
		expect(init?.signal).toBe(signal);
		expect(new Headers(init?.headers).get(PROTOCOL_VERSION_HEADER)).toBe(PROTOCOL_VERSION);
	});
});
