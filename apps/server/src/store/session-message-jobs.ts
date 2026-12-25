import { randomUUID } from "node:crypto";
import { KitSessionDeletionsEntity } from "../entity/tables/kit-session-deletions.entity.ts";
import { KitSessionMessageJobsEntity } from "../entity/tables/kit-session-message-jobs.entity.ts";
import { KitSessionsEntity } from "../entity/tables/kit-sessions.entity.ts";
import type { StoreDatabase } from "./database.ts";

export interface SessionMessageJob {
	job_id: string;
	webhook_id: string;
	session_id: string;
	trigger_type: string;
	status: string;
	attempts: number;
	available_at: string;
	lease_until: string | null;
	generation: number;
	merged_into_job_id: string | null;
	page_token: string | null;
	pages_written: number;
	/** 领取前已有半轮进度。只挂在这次运行的内存对象上，不入库。 */
	resumesPartial?: boolean;
	stored_bytes: number;
	error_code: string | null;
	created_at: string;
	updated_at: string;
}

export interface SessionMessageTarget {
	subject_id: string;
	purpose: "experience" | "admin_debug";
}

function asJob(row: KitSessionMessageJobsEntity): SessionMessageJob {
	return {
		job_id: row.job_id!,
		webhook_id: row.webhook_id,
		session_id: row.session_id,
		trigger_type: row.trigger_type,
		status: row.status,
		attempts: row.attempts,
		available_at: row.available_at,
		lease_until: row.lease_until,
		generation: row.generation,
		merged_into_job_id: row.merged_into_job_id,
		page_token: row.page_token,
		pages_written: row.pages_written,
		stored_bytes: row.stored_bytes,
		error_code: row.error_code,
		created_at: row.created_at,
		updated_at: row.updated_at,
	};
}

export function createSessionMessageJobStore(db: StoreDatabase) {
	async function queuedJob(sessionId: string) {
		return db.read((manager) =>
			manager
				.createQueryBuilder(KitSessionMessageJobsEntity, "job")
				.select("job.job_id", "job_id")
				.addSelect("job.trigger_type", "trigger_type")
				.where("job.session_id = :sessionId", { sessionId })
				.andWhere("job.status = :status", { status: "queued" })
				.andWhere("job.merged_into_job_id IS NULL")
				.orderBy("job.created_at", "ASC")
				.limit(1)
				.getRawOne<{ job_id: string; trigger_type: string }>(),
		);
	}

	function mergedTriggerType(existing: string, incoming: string) {
		if (incoming === "reconcile" && existing !== "reconcile") return existing;
		if (existing === "reconcile") return incoming;
		return incoming;
	}

	return {
		async accept(input: { webhookId: string; sessionId: string; triggerType: string; now: string }) {
			return db.transaction(async () => {
				const existing = await db.read((manager) =>
					manager.findOne(KitSessionMessageJobsEntity, {
						where: { webhook_id: input.webhookId },
						select: { job_id: true },
					}),
				);
				if (existing) return "duplicate" as const;
				const queued = await queuedJob(input.sessionId);
				const jobId = `job_${randomUUID()}`;
				const status = queued ? "merged" : "queued";
				await db.write((manager) =>
					manager.insert(KitSessionMessageJobsEntity, {
						job_id: jobId,
						webhook_id: input.webhookId,
						session_id: input.sessionId,
						trigger_type: input.triggerType,
						status,
						attempts: 0,
						available_at: input.now,
						lease_until: null,
						generation: 0,
						merged_into_job_id: queued?.job_id ?? null,
						page_token: null,
						pages_written: 0,
						stored_bytes: 0,
						error_code: null,
						created_at: input.now,
						updated_at: input.now,
					}),
				);
				if (queued) {
					await db.write((manager) =>
						manager.update(
							KitSessionMessageJobsEntity,
							{ job_id: queued.job_id },
							{
								trigger_type: mergedTriggerType(queued.trigger_type, input.triggerType),
								updated_at: input.now,
							},
						),
					);
					return "merged" as const;
				}
				return "inserted" as const;
			});
		},

		async recover(now: string) {
			await db.write((manager) =>
				manager
					.createQueryBuilder()
					.update(KitSessionMessageJobsEntity)
					.set({ status: "queued", lease_until: null, updated_at: now })
					.where("status = :status", { status: "running" })
					.andWhere("lease_until IS NOT NULL")
					.andWhere("lease_until <= :now", { now })
					.execute(),
			);
		},

		async claim(now: string, leaseUntil: string) {
			return db.transaction(async () => {
				const row = await db.read((manager) =>
					manager
						.createQueryBuilder(KitSessionMessageJobsEntity, "job")
						.where("job.status = :status", { status: "queued" })
						.andWhere("job.available_at <= :now", { now })
						.andWhere(
							`job.session_id NOT IN (${manager
								.createQueryBuilder()
								.subQuery()
								.select("running.session_id")
								.from(KitSessionMessageJobsEntity, "running")
								.where("running.status = :running")
								.getQuery()})`,
							{ running: "running" },
						)
						.orderBy(`CASE WHEN job.trigger_type = 'reconcile' THEN 1 ELSE 0 END`, "ASC")
						.addOrderBy("job.created_at", "ASC")
						.limit(1)
						.getOne(),
				);
				if (!row?.job_id) return null;
				const generation = await db.read(async (manager) => {
					const found = await manager
						.createQueryBuilder(KitSessionMessageJobsEntity, "job")
						.select("COALESCE(MAX(job.generation), 0) + 1", "generation")
						.where("job.session_id = :sessionId", { sessionId: row.session_id })
						.getRawOne<{ generation: string | number }>();
					return Number(found?.generation ?? 1);
				});
				await db.write((manager) =>
					manager.update(
						KitSessionMessageJobsEntity,
						{ job_id: row.job_id },
						{ status: "running", lease_until: leaseUntil, generation, updated_at: now },
					),
				);
				return asJob({
					...row,
					status: "running",
					lease_until: leaseUntil,
					generation,
					updated_at: now,
				});
			});
		},

		async target(sessionId: string): Promise<SessionMessageTarget | "missing" | "deleting"> {
			const deletion = await db.read((manager) =>
				manager.findOne(KitSessionDeletionsEntity, {
					where: { session_id: sessionId },
					select: { stage: true },
				}),
			);
			// 仅远端删除已发出后挡写入；preparing/captured 仍允许 flush 收齐正文。
			if (deletion && (deletion.stage === "deleting" || deletion.stage === "uncertain")) return "deleting";
			const session = await db.read((manager) =>
				manager.findOne(KitSessionsEntity, {
					where: { session_id: sessionId },
					select: { subject_id: true, purpose: true },
				}),
			);
			if (!session) return "missing";
			return {
				subject_id: session.subject_id,
				purpose: session.purpose as SessionMessageTarget["purpose"],
			};
		},

		/** 仍持有该代次 running 租约时才允许写正文与进度。 */
		async owns(jobId: string, generation: number) {
			const row = await db.read((manager) =>
				manager.findOne(KitSessionMessageJobsEntity, {
					where: { job_id: jobId, generation, status: "running" },
					select: { job_id: true },
				}),
			);
			return Boolean(row);
		},

		/** SQL 单独回滚时，只有仍持有本次租约的任务可以提高自己的代次。 */
		async advanceGeneration(job: SessionMessageJob, floor: number) {
			if (!Number.isSafeInteger(floor) || floor < 0 || floor >= 2_147_483_647) throw new Error("无效的消息同步代次");
			const result = await db.write((manager) =>
				manager.update(
					KitSessionMessageJobsEntity,
					{ job_id: job.job_id, generation: job.generation, status: "running" },
					{ generation: floor + 1 },
				),
			);
			if (!result.affected) return false;
			job.generation = floor + 1;
			return true;
		},

		/** 只包围 SQL 阶段切换，不在事务中等待 Provider 或消息库。 */
		transaction: <T>(work: () => Promise<T>) => db.transaction(work),

		async savePage(
			jobId: string,
			generation: number,
			input: { pageToken: string | null; pagesWritten: number; storedBytes: number; leaseUntil: string; now: string },
		) {
			const result = await db.write((manager) =>
				manager.update(
					KitSessionMessageJobsEntity,
					{ job_id: jobId, generation, status: "running" },
					{
						page_token: input.pageToken,
						pages_written: input.pagesWritten,
						stored_bytes: input.storedBytes,
						lease_until: input.leaseUntil,
						updated_at: input.now,
					},
				),
			);
			return (result.affected ?? 0) > 0;
		},

		async requeue(
			jobId: string,
			generation: number,
			input: { attempts: number; availableAt: string; errorCode: string; now: string },
		) {
			await db.write((manager) =>
				manager.update(
					KitSessionMessageJobsEntity,
					{ job_id: jobId, generation, status: "running" },
					{
						status: "queued",
						attempts: input.attempts,
						available_at: input.availableAt,
						error_code: input.errorCode,
						lease_until: null,
						updated_at: input.now,
					},
				),
			);
		},

		async finish(
			jobId: string,
			generation: number,
			status: "succeeded" | "failed" | "skipped",
			errorCode: string | null,
			now: string,
		) {
			const result = await db.write((manager) =>
				manager.update(
					KitSessionMessageJobsEntity,
					{ job_id: jobId, generation, status: "running" },
					{ status, error_code: errorCode, lease_until: null, updated_at: now },
				),
			);
			return (result.affected ?? 0) > 0;
		},

		async latestUnmerged(sessionId: string) {
			return db.read((manager) =>
				manager
					.createQueryBuilder(KitSessionMessageJobsEntity, "job")
					.select("job.status", "status")
					.addSelect("job.error_code", "error_code")
					.where("job.session_id = :sessionId", { sessionId })
					.andWhere("job.merged_into_job_id IS NULL")
					.orderBy("job.created_at", "DESC")
					.limit(1)
					.getRawOne<{ status: string; error_code: string | null }>(),
			);
		},

		async activeCount() {
			const row = await db.read((manager) =>
				manager
					.createQueryBuilder(KitSessionMessageJobsEntity, "job")
					.select("COUNT(*)", "count")
					.where("job.status IN (:...statuses)", { statuses: ["queued", "running"] })
					.andWhere("job.merged_into_job_id IS NULL")
					.getRawOne<{ count: string | number }>(),
			);
			return Number(row?.count ?? 0);
		},

		async inflight(sessionId: string) {
			const row = await db.read((manager) =>
				manager
					.createQueryBuilder(KitSessionMessageJobsEntity, "job")
					.select("job.status", "status")
					.where("job.session_id = :sessionId", { sessionId })
					.andWhere("job.status IN (:...statuses)", { statuses: ["queued", "running"] })
					.andWhere("job.merged_into_job_id IS NULL")
					.orderBy(`CASE job.status WHEN 'running' THEN 0 ELSE 1 END`)
					.limit(1)
					.getRawOne<{ status: "queued" | "running" }>(),
			);
			return row?.status ?? null;
		},

		/** 历史请求领取本会话已有任务，不等后台退避。其他会话的任务不动。 */
		async claimSession(sessionId: string, now: string, leaseUntil: string) {
			return db.transaction(async () => {
				await db.write((manager) =>
					manager
						.createQueryBuilder()
						.update(KitSessionMessageJobsEntity)
						.set({ available_at: now, updated_at: now })
						.where("session_id = :sessionId", { sessionId })
						.andWhere("status = :status", { status: "queued" })
						.andWhere("merged_into_job_id IS NULL")
						.andWhere("available_at > :now", { now })
						.execute(),
				);
				const row = await db.read((manager) =>
					manager
						.createQueryBuilder(KitSessionMessageJobsEntity, "job")
						.where("job.session_id = :sessionId", { sessionId })
						.andWhere("job.status = :status", { status: "queued" })
						.andWhere("job.available_at <= :now", { now })
						.andWhere("job.merged_into_job_id IS NULL")
						.andWhere(
							`job.session_id NOT IN (${manager
								.createQueryBuilder()
								.subQuery()
								.select("running.session_id")
								.from(KitSessionMessageJobsEntity, "running")
								.where("running.status = :running")
								.getQuery()})`,
							{ running: "running" },
						)
						.orderBy("job.created_at", "ASC")
						.limit(1)
						.getOne(),
				);
				if (!row?.job_id) return null;
				const generation = await db.read(async (manager) => {
					const found = await manager
						.createQueryBuilder(KitSessionMessageJobsEntity, "job")
						.select("COALESCE(MAX(job.generation), 0) + 1", "generation")
						.where("job.session_id = :sessionId", { sessionId: row.session_id })
						.getRawOne<{ generation: string | number }>();
					return Number(found?.generation ?? 1);
				});
				// 历史接手不能沿用半轮游标，否则删缺看不到第一页已经消失的事件。
				const resumesPartial = row.page_token != null || row.pages_written > 0;
				await db.write((manager) =>
					manager.update(
						KitSessionMessageJobsEntity,
						{ job_id: row.job_id },
						{
							status: "running",
							lease_until: leaseUntil,
							generation,
							page_token: null,
							pages_written: 0,
							stored_bytes: 0,
							updated_at: now,
						},
					),
				);
				const job = asJob({
					...row,
					status: "running",
					lease_until: leaseUntil,
					generation,
					page_token: null,
					pages_written: 0,
					stored_bytes: 0,
					updated_at: now,
				});
				if (resumesPartial) job.resumesPartial = true;
				return job;
			});
		},

		async outcome(jobId: string) {
			const row = await db.read((manager) =>
				manager.findOne(KitSessionMessageJobsEntity, {
					where: { job_id: jobId },
					select: { status: true, error_code: true },
				}),
			);
			return row ? { status: row.status, error_code: row.error_code } : undefined;
		},

		async hasNewerWork(sessionId: string, jobId: string) {
			const row = await db.read((manager) =>
				manager
					.createQueryBuilder(KitSessionMessageJobsEntity, "job")
					.select("job.job_id", "job_id")
					.where("job.session_id = :sessionId", { sessionId })
					.andWhere("job.job_id != :jobId", { jobId })
					.andWhere("job.status = :status", { status: "queued" })
					.andWhere("job.merged_into_job_id IS NULL")
					.limit(1)
					.getRawOne<{ job_id: string }>(),
			);
			return Boolean(row);
		},
	};
}

export type SessionMessageJobStore = ReturnType<typeof createSessionMessageJobStore>;
