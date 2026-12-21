import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../protocol/index.ts";
import { createKitClient } from "../providers/kit/client.ts";
import { createSessionDirectory } from "./session-directory.ts";

const row = (id: string, status: string): SessionSummary => ({
	session_id: id,
	agent_slug: "assistant",
	created_at: "2026-12-01T00:00:00.000Z",
	status,
});
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });

/** 单行目录桩：/api/kit/sessions 恒回该行，状态可现场切换，请求数可观测（轮询节拍即请求数）。 */
function harness(rowId: string) {
	let status = "requires_action";
	let sessionsRequests = 0;
	const client = createKitClient({
		baseUrl: "https://kit.example",
		fetchImpl: async (input) => {
			if (new URL(String(input)).pathname === "/api/kit/session-agents") return json({ data: ["assistant"] });
			sessionsRequests += 1;
			return json({ data: [row(rowId, status)], next_page_token: null });
		},
	});
	return {
		client,
		requests: () => sessionsRequests,
		setStatus: (next: string) => {
			status = next;
		},
	};
}

describe("会话目录状态轮询", () => {
	it("打开行执行中但索引残留 requires_action 时轮询回正，写回 running 后停", async () => {
		vi.useFakeTimers();
		const h = harness("s-open");
		const directory = createSessionDirectory(h.client);
		try {
			directory.start();
			await vi.advanceTimersByTimeAsync(0);
			const baseline = h.requests();
			expect(baseline).toBeGreaterThan(0);

			const stop = directory.watchStatuses("s-open", true);
			try {
				// 旧逻辑只认 running 行，审批暂停期间不轮询、恢复后滞留「等待」；回归点。
				await vi.advanceTimersByTimeAsync(0);
				expect(h.requests()).toBeGreaterThan(baseline);

				h.setStatus("running");
				await vi.advanceTimersByTimeAsync(4000);
				expect(directory.getSnapshot().recent.sessions[0]?.status).toBe("running");
				const settled = h.requests();

				await vi.advanceTimersByTimeAsync(12000);
				expect(h.requests()).toBe(settled);
			} finally {
				stop();
			}
		} finally {
			vi.useRealTimers();
			directory.dispose();
		}
	});

	it("后台会话停在 requires_action 时持续轮询，回落后停止", async () => {
		vi.useFakeTimers();
		const h = harness("s-bg");
		const directory = createSessionDirectory(h.client);
		try {
			directory.start();
			await vi.advanceTimersByTimeAsync(0);
			const baseline = h.requests();

			const stop = directory.watchStatuses("s-open", false);
			try {
				// 旧逻辑只认 running 行，后台 requires_action 不会触发轮询；回归点。
				await vi.advanceTimersByTimeAsync(0);
				expect(h.requests()).toBeGreaterThan(baseline);

				h.setStatus("idle");
				await vi.advanceTimersByTimeAsync(4000);
				const settled = h.requests();

				await vi.advanceTimersByTimeAsync(12000);
				expect(h.requests()).toBe(settled);
			} finally {
				stop();
			}
		} finally {
			vi.useRealTimers();
			directory.dispose();
		}
	});

	it("打开行 running 且索引一致时不轮询", async () => {
		vi.useFakeTimers();
		const h = harness("s-open");
		h.setStatus("running");
		const directory = createSessionDirectory(h.client);
		try {
			directory.start();
			await vi.advanceTimersByTimeAsync(0);
			const baseline = h.requests();

			const stop = directory.watchStatuses("s-open", true);
			try {
				await vi.advanceTimersByTimeAsync(12000);
				expect(h.requests()).toBe(baseline);
			} finally {
				stop();
			}
		} finally {
			vi.useRealTimers();
			directory.dispose();
		}
	});
});
