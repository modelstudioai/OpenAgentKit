import { useEffect, useMemo, useState } from "react";

export interface ListedCheck {
	slug: string;
	phase: "loading" | "settled";
}

/** 显式 slug 只匹配该角色；没有 slug 时才回落到目录第一项。 */
export function resolveListedAgent<T extends { slug: string }>(
	agents: readonly T[],
	agentSlug: string | null,
): T | null {
	if (agentSlug) return agents.find((agent) => agent.slug === agentSlug) ?? null;
	return agents[0] ?? null;
}

/**
 * 地址里的角色不在当前目录时补拉一次。
 * 进窗口时的空列表不能直接当成「还没上架」：广场可能已经刷新，目录还停在旧快照。
 */
export function nextListedCheck(input: {
	agentSlug: string | null;
	found: boolean;
	loading: boolean;
	check: ListedCheck | null;
}): { check: ListedCheck | null; reload: boolean } {
	const { agentSlug, found, loading, check } = input;
	if (agentSlug === null || found) return { check: null, reload: false };
	if (check?.slug === agentSlug && check.phase === "settled") return { check, reload: false };
	if (check?.slug === agentSlug && check.phase === "loading") {
		return loading ? { check, reload: false } : { check: { slug: agentSlug, phase: "settled" }, reload: false };
	}
	if (loading) return { check, reload: false };
	return { check: { slug: agentSlug, phase: "loading" }, reload: true };
}

/** 这一轮补拉还没结束时继续显示加载，不要先闪「还没有上架的 Agent」。 */
export function listedAgentPending(agentSlug: string | null, found: boolean, check: ListedCheck | null): boolean {
	if (agentSlug === null || found) return false;
	return !(check?.slug === agentSlug && check.phase === "settled");
}

export function useListedAgent<T extends { slug: string }>(
	agents: readonly T[],
	agentSlug: string | null,
	loading: boolean,
	reload: () => void,
) {
	const agent = useMemo(() => resolveListedAgent(agents, agentSlug), [agents, agentSlug]);
	const [check, setCheck] = useState<ListedCheck | null>(null);
	const found = agentSlug !== null && agent !== null;
	useEffect(() => {
		const next = nextListedCheck({ agentSlug, found, loading, check });
		if (next.reload) reload();
		if (next.check !== check) setCheck(next.check);
	}, [agentSlug, found, loading, check, reload]);
	return { agent, waiting: listedAgentPending(agentSlug, found, check) };
}
