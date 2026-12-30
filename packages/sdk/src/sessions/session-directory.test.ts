import { describe, expect, it, onTestFinished, vi } from "vitest";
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

/** 模拟按最近活动排序的可变目录，游标由返回范围决定，用于检测刷新后跳页或重复。 */
async function directoryFixture(count: number, moreRows: SessionSummary[] = []) {
	vi.useFakeTimers();
	const rows = [...Array.from({ length: count }, (_, i) => row(`s${i}`, "idle")), ...moreRows];
	const requests: { agent: string | null; offset: number; limit: number }[] = [];
	const failures = new Set<number>();
	const readPage = (params: URLSearchParams) => {
		const agent = params.get("agent_slug");
		const offset = Number(params.get("page_token"));
		const limit = Number(params.get("limit"));
		requests.push({ agent, offset, limit });
		if (failures.has(offset)) return new Response("unavailable", { status: 503 });
		const source = agent ? rows.filter((r) => r.agent_slug === agent) : rows;
		const end = offset + limit;
		return json({ data: source.slice(offset, end), next_page_token: end < source.length ? String(end) : null });
	};
	const client = createKitClient({
		baseUrl: "https://kit.example",
		fetchImpl: async (input, init) => {
			const { pathname, searchParams } = new URL(String(input));
			if (pathname.endsWith("/session-agents")) return json({ data: [...new Set(rows.map((r) => r.agent_slug))] });
			if (pathname.endsWith("/plan")) return json({ data: { plan_id: "plan", confirm_token: "fixture" } });
			const id = pathname.split("/")[4];
			if (init?.method === "PATCH") {
				const item = rows.find((r) => r.session_id === id)!;
				item.title = JSON.parse(String(init.body)).title;
				return json({ data: item });
			}
			if (init?.method === "DELETE" || pathname.endsWith("/archive")) {
				const index = rows.findIndex((r) => r.session_id === id);
				if (index < 0) return new Response("not found", { status: 404 });
				rows.splice(index, 1);
				return json({ data: { archived: true, deleted: true } });
			}
			return readPage(searchParams);
		},
	});
	const directory = createSessionDirectory(client);
	onTestFinished(() => {
		directory.dispose();
		vi.useRealTimers();
	});
	const flush = () => vi.advanceTimersByTimeAsync(0);
	directory.start();
	await flush();
	const snapshot = directory.getSnapshot;
	for (const group of snapshot().groups) group.load();
	await flush();
	return { client, directory, snapshot, rows, requests, failures, flush };
}

describe("已加载的会话目录", () => {
	it("改名、回合终态和头部插入后保留两区历史，下一页从刷新后的末行继续", async () => {
		const { directory, snapshot, rows, flush } = await directoryFixture(40);
		snapshot().recent.loadMore();
		snapshot().groups[0]?.loadMore();
		await flush();
		await directory.rename("s16", "新的标题");
		await flush();
		expect(snapshot().recent.sessions[16]?.title).toBe("新的标题");
		expect(snapshot().groups[0]?.sessions[16]?.title).toBe("新的标题");

		directory.observeChat({ sessionId: "new", phase: "running", failed: false });
		rows.unshift(row("new", "idle"));
		directory.observeChat({ sessionId: "new", phase: "idle", failed: false });
		await flush();
		for (const page of [snapshot().recent, snapshot().groups[0]!]) {
			expect(page.sessions).toEqual(rows.slice(0, 21));
			page.loadMore();
		}
		await flush();
		expect(snapshot().recent.sessions).toEqual(rows.slice(0, 31));
		expect(snapshot().groups[0]?.sessions).toEqual(rows.slice(0, 31));
	});

	it.each(["archive", "delete"] as const)("确认 %s 后即使刷新失败，两区也不再展示被移除的行", async (action) => {
		const { directory, snapshot, failures, rows, flush } = await directoryFixture(32);
		snapshot().recent.loadMore();
		snapshot().groups[0]?.loadMore();
		await flush();
		await directory.actions.request("s13", action);
		expect(snapshot().recent.sessions[13]?.session_id).toBe("s13");
		failures.add(0);
		await directory.actions.confirm();
		await flush();
		for (const page of [snapshot().recent, snapshot().groups[0]!]) {
			expect(page.error).toBeTruthy();
			expect(page.sessions).toEqual(rows.slice(0, 19));
		}
		failures.clear();
		snapshot().recent.retry();
		await flush();
		snapshot().recent.loadMore();
		await flush();
		expect(snapshot().recent.sessions).toEqual(rows.slice(0, 29));
	});

	it("按活跃会话选择请求，一轮只提交一次，无变化时不发布快照", async () => {
		const { directory, snapshot, rows, requests, flush } = await directoryFixture(10, [
			{ ...row("other", "requires_action"), agent_slug: "other" },
			{ ...row("quiet", "idle"), agent_slug: "quiet" },
		]);
		rows[0]!.status = "running";
		directory.reload();
		await flush();
		const initial = snapshot();
		requests.length = 0;
		const listener = vi.fn();
		const unsubscribe = directory.subscribe(listener);
		const stop = directory.watchStatuses(null, false);
		onTestFinished(() => {
			unsubscribe();
			stop();
		});
		await flush();
		expect(requests.map((request) => request.agent)).toEqual([null, "other"]);
		expect(snapshot()).toBe(initial);
		expect(listener).not.toHaveBeenCalled();
		rows[0]!.status = "idle";
		rows[10]!.status = "idle";
		await vi.advanceTimersByTimeAsync(12000);
		expect(listener).toHaveBeenCalledTimes(1);
		expect(requests).toHaveLength(4);
		expect(snapshot().groups[2]).toBe(initial.groups[2]);
		expect(snapshot().recent.sessions[0]?.status).toBe("idle");
		expect(snapshot().groups[0]?.sessions[0]?.status).toBe("idle");
		expect(snapshot().groups[1]?.sessions[0]?.status).toBe("idle");
	});

	it("目录移除分组后取消它的后续刷新，销毁目录时停止轮询", async () => {
		const { directory, snapshot, rows, requests, flush } = await directoryFixture(10, [
			{ ...row("old", "idle"), agent_slug: "old" },
		]);
		rows.pop();
		directory.reloadGroups();
		await flush();
		expect(snapshot().groups.map((group) => group.slug)).toEqual(["assistant"]);
		requests.length = 0;
		rows[0]!.status = "running";
		directory.reload();
		await flush();
		expect(requests.map(({ agent }) => agent)).toEqual([null, "assistant"]);
		directory.watchStatuses(null, false);
		await flush();
		directory.dispose();
		requests.length = 0;
		await vi.advanceTimersByTimeAsync(8000);
		expect(requests).toHaveLength(0);
	});

	it("其他端归档最后一个后台运行会话，完整空页清理两区后停止轮询", async () => {
		const { directory, snapshot, rows, requests, flush } = await directoryFixture(1);
		rows[0]!.status = "running";
		directory.reload();
		await flush();
		rows.pop();
		requests.length = 0;
		onTestFinished(directory.watchStatuses(null, false));
		await vi.advanceTimersByTimeAsync(16000);
		expect(snapshot().recent.sessions).toEqual([]);
		expect(snapshot().groups[0]?.sessions).toEqual([]);
		expect(requests).toHaveLength(1);
	});

	it("未读至末页、请求失败或当前仍在执行时不因目标缺席而删行", async () => {
		const { directory, snapshot, rows, failures, flush } = await directoryFixture(40);
		rows[0]!.status = "requires_action";
		directory.reload();
		await flush();
		rows.shift();
		const stop = directory.watchStatuses(null, false);
		await flush();
		expect(snapshot().recent.sessions[0]?.session_id).toBe("s0");
		failures.add(0);
		await vi.advanceTimersByTimeAsync(4000);
		expect(snapshot().recent.sessions[0]?.session_id).toBe("s0");
		stop();
		failures.clear();
		rows.length = 0;
		onTestFinished(directory.watchStatuses("s0", true));
		await flush();
		expect(snapshot().recent.sessions[0]?.session_id).toBe("s0");
	});

	it("轮询返回的空页不能覆盖之后独立重载的目录页", async () => {
		const { client, directory, snapshot, rows, flush } = await directoryFixture(1);
		rows[0]!.status = "running";
		directory.reload();
		await flush();
		let finish!: () => void;
		vi.spyOn(client, "sessions").mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = () => resolve({ sessions: [], nextPageToken: null });
				}),
		);
		onTestFinished(directory.watchStatuses(null, false));
		snapshot().recent.reload();
		await flush();
		finish();
		await flush();
		expect(snapshot().recent.sessions).toEqual(rows);
		expect(snapshot().groups[0]?.sessions).toEqual(rows);
	});

	it("首屏命中时只查一页，目标移到已加载的第二页后续查并停止轮询", async () => {
		const { directory, snapshot, rows, requests, flush } = await directoryFixture(40);
		rows[0]!.status = "running";
		directory.reload();
		await flush();
		snapshot().recent.loadMore();
		await flush();
		requests.length = 0;
		onTestFinished(directory.watchStatuses(null, false));
		await flush();
		expect(requests).toEqual([{ agent: null, offset: 0, limit: 10 }]);

		const moved = rows.shift()!;
		moved.status = "idle";
		rows.splice(11, 0, moved);
		requests.length = 0;
		await vi.advanceTimersByTimeAsync(12000);
		expect(snapshot().recent.sessions[0]).toMatchObject({ session_id: "s0", status: "idle" });
		expect(snapshot().groups[0]?.sessions[0]?.status).toBe("idle");
		expect(requests).toEqual([
			{ agent: null, offset: 0, limit: 10 },
			{ agent: null, offset: 10, limit: 10 },
		]);
	});

	it("第 201 条以后的状态按已读范围续查，跨页刷新失败时不提交半份结果", async () => {
		const { directory, snapshot, rows, requests, failures, flush } = await directoryFixture(300);
		rows[209]!.status = "running";
		for (let page = 1; page < 21; page += 1) {
			snapshot().recent.loadMore();
			await flush();
		}
		requests.length = 0;
		rows[209]!.status = "idle";
		const stop = directory.watchStatuses(null, false);
		onTestFinished(stop);
		await vi.advanceTimersByTimeAsync(8000);
		expect(requests.map(({ offset, limit }) => [offset, limit])).toEqual([
			[0, 200],
			[200, 10],
		]);
		expect(snapshot().recent.sessions[209]?.status).toBe("idle");

		const before = snapshot().recent.sessions;
		rows[0]!.title = "更新";
		failures.add(200);
		directory.reload();
		await flush();
		expect(snapshot().recent.sessions).toBe(before);
		expect(snapshot().recent.error).toBeTruthy();
		failures.clear();
		snapshot().recent.retry();
		await flush();
		snapshot().recent.loadMore();
		await flush();
		expect(snapshot().recent.sessions).toEqual(rows.slice(0, 220));
	});
});
