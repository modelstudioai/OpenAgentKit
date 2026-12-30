import type { SessionSummary } from "@openagentkit/sdk/protocol";
import { describe, expect, it, vi } from "vitest";
import { directoryView } from "./directory-view.ts";
import type { SessionDirectory } from "./use-session-directory.ts";

const detail: SessionSummary = { session_id: "old", agent_slug: "docs", created_at: "2026-12-01", title: "历史标题" };
function fixture(): Pick<SessionDirectory, "loading" | "groups" | "recent" | "selectedFrom"> {
	const page = {
		sessions: [],
		initialized: true,
		loading: false,
		loadingMore: false,
		hasMore: true,
		error: null,
		load: vi.fn(),
		reload: vi.fn(),
		loadMore: vi.fn(),
		retry: vi.fn(),
	};
	return {
		loading: false,
		groups: [{ ...page, slug: "docs" }],
		recent: { ...page, sessions: [], applySummaries: vi.fn() },
		selectedFrom: null,
	};
}
describe("侧栏直达历史会话", () => {
	it("未翻到的当前项仅在分组视图补齐，翻到后以索引为准", () => {
		const directory = fixture();
		const view = directoryView(directory, detail, "old", "docs");
		expect(view.groups[0]?.sessions).toEqual([detail]);
		expect(view.recent).toBe(directory.recent);
		expect(directory.groups[0]?.sessions).toEqual([]);
		directory.groups[0]?.sessions.push({ ...detail, title: "新标题" });
		expect(directoryView(directory, detail, "old", "docs")).toBe(directory);
	});
	it("历史只读或来自最近的会话保持在最近分区", () => {
		const directory = fixture();
		const view = directoryView(directory, { ...detail, history_only: true }, "old", "docs");
		expect(view.recent.sessions).toEqual([detail]);
		expect(view.selectedFrom).toEqual({ sessionId: "old", section: "recent" });
		expect(view.groups).toBe(directory.groups);
		directory.selectedFrom = { sessionId: "old", section: "recent" };
		expect(directoryView(directory, detail, "old", "docs").recent.sessions).toEqual([detail]);
	});
	it("切换中迟到的详情、不可读及归档会话不进入列表", () => {
		const directory = fixture();
		expect(directoryView(directory, detail, "new", "docs")).toBe(directory);
		expect(directoryView(directory, detail, "old", "other")).toBe(directory);
		expect(directoryView(directory, detail, null, "docs")).toBe(directory);
		expect(directoryView(directory, { ...detail, status: "archived" }, "old", "docs")).toBe(directory);
	});
});
