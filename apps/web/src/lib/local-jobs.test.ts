import type { LocalBashJob, LocalBashJobLogs } from "@openagentkit/sdk/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { createLocalJobsView, localJobUrl } from "./local-jobs.ts";

const job: LocalBashJob = { job_id: "job_1", command: "pnpm dev", cwd: ".", status: "running" };
const stopped: LocalBashJob = { ...job, status: "stopped" };
const logs: LocalBashJobLogs = { job, stdout: "ready", stderr: "", truncated: false };
afterEach(() => vi.useRealTimers());

it("丢弃停止前发出的过期列表响应；退出视图仅取消轮询", async () => {
	vi.useFakeTimers();
	let finish!: (result: { jobs: LocalBashJob[] }) => void;
	const api = {
		listLocalJobs: vi
			.fn()
			.mockResolvedValueOnce({ jobs: [job] })
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			),
		localJobLogs: vi.fn().mockResolvedValue(logs),
		stopLocalJob: vi.fn().mockResolvedValue(stopped),
	};
	const view = createLocalJobsView(api, "sess_1");
	const close = view.start();
	await vi.advanceTimersByTimeAsync(3000);
	expect(api.listLocalJobs).toHaveBeenCalledTimes(2);
	await view.stop(job.job_id);
	finish({ jobs: [job] });
	await vi.advanceTimersByTimeAsync(0);
	expect(view.getSnapshot().jobs).toEqual([stopped]);
	close();
	await vi.advanceTimersByTimeAsync(30_000);
	expect(api.listLocalJobs).toHaveBeenCalledTimes(2);
	expect(api.stopLocalJob).toHaveBeenCalledTimes(1);
});
it("链接只打开无凭据的回环 HTTP 地址", () => {
	expect(localJobUrl("http://[::1]:5199")).toBe("http://[::1]:5199/");
	expect(localJobUrl("http://localhost.example.com")).toBeUndefined();
	expect(localJobUrl("javascript:alert(1)")).toBeUndefined();
	expect(localJobUrl("http://name@localhost")).toBeUndefined();
});
