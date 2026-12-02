import { isDeepStrictEqual } from "node:util";
import { type BashJobs, createBashJobs } from "@openagentkit/collaboration-sdk/node";
import { KitError } from "@openagentkit/sdk/protocol";
import type { SessionIndex } from "../store/sessions.ts";
import type { BashDirectory } from "./local-workspaces.ts";

export interface BashOwner {
	sessionId: string;
	slug: string;
	memberId: string;
}

const notFound = () => new KitError("not_found", "找不到当前会话的后台任务");
const cleanupUnknown = () => new KitError("conflict", "无法确认本机任务已停止。请检查宿主进程后重新启动 Kit。");
const retentionMs = 15 * 60_000;

/** 一个控制器只服务一个成员、会话和工作区选择。日志及命令随控制器释放。 */
export function createSessionBashJobs(directory: (owner: BashOwner) => Promise<BashDirectory | undefined>) {
	interface Entry {
		owner: BashOwner;
		binding: BashDirectory;
		jobs: BashJobs;
		users: number;
		lastUsed: number;
	}
	const sessions = new Map<string, Entry>();
	const retiring = new Map<string, Promise<void>>();
	let closed = false;
	let timer: NodeJS.Timeout | undefined;

	function matches(entry: Entry, owner: BashOwner, binding: BashDirectory | undefined) {
		return (
			entry.owner.memberId === owner.memberId &&
			entry.owner.slug === owner.slug &&
			isDeepStrictEqual(entry.binding, binding)
		);
	}

	function release(entry: Entry) {
		const { sessionId } = entry.owner;
		if (sessions.get(sessionId) !== entry) return retiring.get(sessionId);
		sessions.delete(sessionId);
		if (!sessions.size) {
			clearTimeout(timer);
			timer = undefined;
		}
		const done = entry.jobs.close().then(
			() => {
				retiring.delete(sessionId);
			},
			() => {
				throw cleanupUnknown();
			},
		);
		retiring.set(sessionId, done);
		return done;
	}

	function schedule() {
		if (timer || closed || !sessions.size) return;
		timer = setTimeout(async () => {
			timer = undefined;
			try {
				await Promise.allSettled(
					Array.from(sessions.values(), async (entry) => {
						const current = await directory(entry.owner).catch(() => undefined);
						if (!matches(entry, entry.owner, current)) return release(entry);
						if (entry.users || Date.now() - entry.lastUsed < retentionMs) return;
						if (!entry.jobs.list().some((job) => job.status === "running" || job.status === "starting"))
							await release(entry);
					}),
				);
			} finally {
				schedule();
			}
		}, 30_000);
		timer.unref();
	}

	function lookup(owner: BashOwner, binding: BashDirectory) {
		const entry = sessions.get(owner.sessionId);
		return entry && matches(entry, owner, binding) ? entry : undefined;
	}

	function acquire(owner: BashOwner, binding: BashDirectory) {
		if (closed) throw new KitError("conflict", "本机任务服务正在关闭");
		const existing = sessions.get(owner.sessionId);
		if (existing) {
			if (!matches(existing, owner, binding)) throw new KitError("conflict", "工作区已变更，请刷新");
			return existing;
		}
		if (sessions.size >= 128) throw new KitError("rate_limited", "本机任务会话已达上限，请稍后重试");
		const entry: Entry = { owner, binding, jobs: createBashJobs(), users: 0, lastUsed: Date.now() };
		sessions.set(owner.sessionId, entry);
		schedule();
		return entry;
	}

	return {
		forPreview(owner: BashOwner, binding: BashDirectory) {
			return lookup(owner, binding)?.jobs ?? createBashJobs();
		},
		async use<T>(owner: BashOwner, binding: BashDirectory, run: (jobs: BashJobs) => Promise<T>) {
			const pending = retiring.get(owner.sessionId);
			if (pending) {
				await pending;
				throw new KitError("conflict", "任务范围已变更，请刷新");
			}
			const entry = acquire(owner, binding);
			entry.users++;
			try {
				return await run(entry.jobs);
			} finally {
				entry.users--;
				entry.lastUsed = Date.now();
				if (!entry.users && !entry.jobs.list().length) await release(entry);
			}
		},
		async inspect(owner: BashOwner) {
			const entry = sessions.get(owner.sessionId);
			if (!entry) {
				await retiring.get(owner.sessionId);
				return;
			}
			if (entry.owner.memberId !== owner.memberId || entry.owner.slug !== owner.slug) return;
			const binding = await directory(owner);
			if (sessions.get(owner.sessionId) !== entry) return;
			if (!matches(entry, owner, binding)) {
				await release(entry);
				return;
			}
			entry.lastUsed = Date.now();
			return entry.jobs;
		},
		async stopSession(sessionId: string) {
			const entry = sessions.get(sessionId);
			await (entry ? release(entry) : retiring.get(sessionId));
		},
		async close() {
			closed = true;
			await Promise.all([...retiring.values(), ...[...sessions.values()].map(release)]);
		},
	};
}

/** REST 与模型共享同一批任务。路由传入已经认证的成员身份，此处复核会话归属与所选项目。 */
export function createLocalJobsService(
	index: Pick<SessionIndex, "workspace">,
	inspect?: (owner: BashOwner, api: "ma" | "agents") => Promise<BashJobs | undefined> | undefined,
) {
	async function owned(sessionId: string, memberId: string) {
		const row = await index.workspace(sessionId);
		if (!row || row.subject_id !== memberId) throw notFound();
		if (row.agent_slug) return inspect?.({ sessionId, memberId, slug: row.agent_slug }, row.session_api);
	}
	async function withJob<T>(
		sessionId: string,
		memberId: string,
		jobId: string,
		read: (jobs: BashJobs) => T | Promise<T>,
	) {
		const jobs = await owned(sessionId, memberId);
		if (!jobs?.list().some((job) => job.job_id === jobId)) throw notFound();
		const result = await read(jobs);
		if (jobs !== (await owned(sessionId, memberId))) throw notFound();
		return result;
	}
	return {
		async list(sessionId: string, memberId: string) {
			return { jobs: (await owned(sessionId, memberId))?.list() ?? [] };
		},
		async logs(sessionId: string, memberId: string, jobId: string) {
			return withJob(sessionId, memberId, jobId, (jobs) => jobs.logs(jobId));
		},
		async stop(sessionId: string, memberId: string, jobId: string) {
			return withJob(sessionId, memberId, jobId, async (jobs) => {
				try {
					return await jobs.stop(jobId);
				} catch {
					throw cleanupUnknown();
				}
			});
		},
	};
}

export type LocalJobsService = ReturnType<typeof createLocalJobsService>;
