import { expect, it, vi } from "vitest";
import { createSessionBashJobs } from "../src/services/local-jobs.ts";

it("清理结果未知时，同一会话不能继续启动、切换或将任务列表报告为空", async () => {
	const binding = { root: "/fixture", scopeId: "scope" };
	const owner = { sessionId: "session", slug: "agent", memberId: "owner" };
	const registry = createSessionBashJobs(async () => binding);
	const next = vi.fn(async () => undefined);
	await registry.use(owner, binding, async (jobs) => {
		vi.spyOn(jobs, "list").mockReturnValue([
			{ job_id: "job", command: "fixture", cwd: binding.root, status: "running" },
		]);
		vi.spyOn(jobs, "close").mockRejectedValue(new Error("fixture"));
	});
	await expect(registry.stopSession(owner.sessionId)).rejects.toMatchObject({ code: "conflict" });
	await expect(registry.use(owner, binding, next)).rejects.toMatchObject({ code: "conflict" });
	await expect(registry.inspect(owner)).rejects.toMatchObject({ code: "conflict" });
	await expect(registry.stopSession(owner.sessionId)).rejects.toMatchObject({ code: "conflict" });
	expect(next).not.toHaveBeenCalled();
	await registry.use({ ...owner, sessionId: "other" }, binding, next);
	expect(next).toHaveBeenCalledOnce();
	await expect(registry.close()).rejects.toMatchObject({ code: "conflict" });
});
