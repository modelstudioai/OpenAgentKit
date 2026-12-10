import { describe, expect, it } from "vitest";
import { listedAgentPending, nextListedCheck, resolveListedAgent } from "./listed-agent.ts";

const agents = [{ slug: "listed" }, { slug: "other" }];

describe("对话目录解析", () => {
	it("指定 slug 只打开该角色，不回落到目录第一项", () => {
		expect(resolveListedAgent(agents, "other")?.slug).toBe("other");
		expect(resolveListedAgent(agents, "missing")).toBeNull();
		expect(resolveListedAgent(agents, null)?.slug).toBe("listed");
		expect(resolveListedAgent([], null)).toBeNull();
	});

	it("目录里没有地址上的角色时补拉一次，结束后才允许空态", () => {
		const started = nextListedCheck({ agentSlug: "new", found: false, loading: false, check: null });
		expect(started).toEqual({ check: { slug: "new", phase: "loading" }, reload: true });
		expect(listedAgentPending("new", false, started.check)).toBe(true);

		const inflight = nextListedCheck({ agentSlug: "new", found: false, loading: true, check: started.check });
		expect(inflight.reload).toBe(false);
		expect(inflight.check).toBe(started.check);

		const settled = nextListedCheck({ agentSlug: "new", found: false, loading: false, check: started.check });
		expect(settled).toEqual({ check: { slug: "new", phase: "settled" }, reload: false });
		expect(listedAgentPending("new", false, settled.check)).toBe(false);
		expect(nextListedCheck({ agentSlug: "new", found: false, loading: false, check: settled.check }).reload).toBe(
			false,
		);
	});

	it("初次加载还在进行时不重复请求，找到角色后结束等待", () => {
		const initial = nextListedCheck({ agentSlug: "new", found: false, loading: true, check: null });
		expect(initial).toEqual({ check: null, reload: false });
		expect(listedAgentPending("new", false, null)).toBe(true);
		expect(nextListedCheck({ agentSlug: "new", found: true, loading: false, check: null })).toEqual({
			check: null,
			reload: false,
		});
		expect(listedAgentPending("new", true, null)).toBe(false);
		expect(listedAgentPending(null, false, null)).toBe(false);
	});
});
