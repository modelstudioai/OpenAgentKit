import type { LocalBashJob, LocalBashJobLogs } from "@openagentkit/sdk/protocol";
import { KitError } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";

type JobsClient = Pick<KitClient, "listLocalJobs" | "localJobLogs" | "stopLocalJob">;
interface JobsSnapshot {
	jobs: LocalBashJob[];
	logs: LocalBashJobLogs | null;
	stopping: string | null;
	error: boolean;
}
const initial = (): JobsSnapshot => ({ jobs: [], logs: null, stopping: null, error: false });

/** 每个聊天视图拥有独立的轮询。退出视图只取消请求，任务由服务端管理。 */
export function createLocalJobsView(client: JobsClient, sessionId: string) {
	let state = initial();
	let lease: AbortController | undefined;
	let logRequest = 0;
	let changes = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const listeners = new Set<() => void>();
	function update(patch: Partial<JobsSnapshot>) {
		state = { ...state, ...patch };
		for (const listener of listeners) listener();
	}
	function acceptList(jobs: LocalBashJob[]) {
		const hasLogs = jobs.some((job) => job.job_id === state.logs?.job.job_id);
		update({ jobs, logs: hasLogs ? state.logs : null, error: false });
	}
	function handleListError(error: unknown, current: AbortController) {
		if (current.signal.aborted) return;
		if (error instanceof KitError && [403, 404, 409].includes(error.status)) {
			current.abort();
			update(initial());
			return;
		}
		update({ error: true });
	}
	async function poll(current: AbortController) {
		const version = changes;
		try {
			const { jobs } = await client.listLocalJobs(sessionId, current.signal);
			if (current.signal.aborted) return;
			if (changes === version) acceptList(jobs);
		} catch (error) {
			handleListError(error, current);
		}
		if (!current.signal.aborted) timer = setTimeout(() => void poll(current), state.jobs.length ? 3000 : 8000);
	}
	async function logs(id: string) {
		const signal = lease?.signal;
		if (!signal || signal.aborted) return;
		const request = ++logRequest;
		update({ error: false, logs: null });
		try {
			const result = await client.localJobLogs(sessionId, id, signal);
			if (!signal.aborted && request === logRequest) update({ logs: result });
		} catch {
			if (!signal.aborted && request === logRequest) update({ error: true });
		}
	}
	async function stop(id: string) {
		const signal = lease?.signal;
		if (!signal || signal.aborted || state.stopping) return;
		update({ stopping: id, error: false });
		try {
			const job = await client.stopLocalJob(sessionId, id, signal);
			if (!signal.aborted) {
				changes++;
				update({ jobs: state.jobs.map((entry) => (entry.job_id === id ? job : entry)) });
			}
		} catch {
			if (!signal.aborted) update({ error: true });
		} finally {
			if (!signal.aborted) update({ stopping: null });
		}
	}
	return {
		getSnapshot: () => state,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		start() {
			lease?.abort();
			clearTimeout(timer);
			const current = new AbortController();
			lease = current;
			void poll(current);
			return () => {
				current.abort();
				clearTimeout(timer);
			};
		},
		logs,
		stop,
	};
}

/** 只把 Kit 验证过的本机 HTTP 地址渲染成链接。 */
export function localJobUrl(value?: string) {
	if (!value) return undefined;
	try {
		const url = new URL(value);
		if (
			["http:", "https:"].includes(url.protocol) &&
			["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
			!url.username &&
			!url.password
		)
			return url.href;
	} catch {
		/* 缺少可打开的地址 */
	}
	return undefined;
}
