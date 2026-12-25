import type { SessionSummary } from "@openagentkit/sdk/protocol";
import type { SessionDirectory } from "./use-session-directory.ts";

/** 搜索或深链可能直达尚未翻到的会话。只补视图中的当前项，不改分页缓存、游标或搜索结果。 */
export function directoryView<T extends Pick<SessionDirectory, "loading" | "groups" | "recent" | "selectedFrom">>(
	directory: T,
	detail: SessionSummary | null | undefined,
	sessionId: string | null,
	agentSlug: string | null,
) {
	if (
		!detail ||
		!sessionId ||
		detail.session_id !== sessionId ||
		detail.agent_slug !== agentSlug ||
		detail.status === "archived" ||
		directory.loading
	)
		return directory;
	const group = directory.groups.find((item) => item.slug === detail.agent_slug);
	const fromRecent = directory.selectedFrom?.sessionId === sessionId && directory.selectedFrom.section === "recent";
	const recent = fromRecent || detail.history_only || !group;
	const page = recent ? directory.recent : group;
	const listed = page.sessions.some((row) => row.session_id === sessionId);
	if (listed && (!recent || fromRecent)) return directory;
	// 详情可能还含附件等字段，仅传显示需要的摘要。已加载的索引行优先，避免标题或状态回退。
	const summary: SessionSummary = {
		session_id: sessionId,
		agent_slug: detail.agent_slug,
		created_at: detail.created_at,
		...(detail.title ? { title: detail.title } : {}),
		...(detail.status ? { status: detail.status } : {}),
	};
	if (recent)
		return {
			...directory,
			selectedFrom: { sessionId, section: "recent" as const },
			recent: listed ? directory.recent : { ...directory.recent, sessions: [summary, ...directory.recent.sessions] },
		};
	if (!group.initialized && !group.error) return directory;
	return {
		...directory,
		groups: directory.groups.map((item) =>
			item === group ? { ...item, sessions: [summary, ...item.sessions] } : item,
		),
	};
}
