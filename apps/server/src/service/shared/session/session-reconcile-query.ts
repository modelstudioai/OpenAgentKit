import type { SelectQueryBuilder } from "typeorm";
import { KitSessionDeletionsEntity } from "../../../entity/tables/kit-session-deletions.entity.ts";
import { KitSessionReconcileCheckedEntity } from "../../../entity/tables/kit-session-reconcile-checked.entity.ts";
import { KitSessionReconcilePendingEntity } from "../../../entity/tables/kit-session-reconcile-pending.entity.ts";
import { KitSessionReconcileProgressEntity } from "../../../entity/tables/kit-session-reconcile-progress.entity.ts";
import { KitSessionsEntity } from "../../../entity/tables/kit-sessions.entity.ts";
import type { StoreDatabase } from "../../../store/database.ts";

export type DirtySegment = "event_id_null" | "epoch_null" | "epoch_empty";
export type RecentSegment = "last_event_at" | "created_at";
export type ReconcilePhase = "pending" | "dirty" | "recent" | "rest";
export type ReconcileProgress = KitSessionReconcileProgressEntity;

const BLOCKED = ["deleting", "uncertain"];

/** 会话消息正文补同步定时任务的进度、名单、已核集合和四类取数。 */
export class SessionReconcileQuery {
	constructor(private readonly db: StoreDatabase) {}

	readProgress() {
		return this.db.read((manager) => manager.findOneBy(KitSessionReconcileProgressEntity, { id: 1 }));
	}

	async ensureProgress() {
		const existing = await this.readProgress();
		if (existing) return existing;
		await this.db.write((manager) =>
			manager.insert(KitSessionReconcileProgressEntity, {
				id: 1,
				status: "idle",
				phase: null,
				cursor_session_id: null,
				cursor_dirty_segment: null,
				cursor_recent_segment: null,
				rest_cursor_session_id: null,
				window_started_at: null,
				checked_count: 0,
				queued_count: 0,
				skipped_count: 0,
				pending_count: 0,
				pending_checked_count: 0,
				heartbeat_at: null,
				started_at: null,
				finished_at: null,
				last_error: null,
			}),
		);
		return (await this.readProgress())!;
	}

	async updateProgress(patch: Partial<ReconcileProgress>) {
		await this.db.write((manager) => manager.update(KitSessionReconcileProgressEntity, { id: 1 }, patch));
		return (await this.readProgress())!;
	}

	async bump(field: "checked_count" | "queued_count" | "skipped_count" | "pending_count" | "pending_checked_count") {
		await this.db.write((manager) =>
			manager
				.createQueryBuilder()
				.update(KitSessionReconcileProgressEntity)
				.set({ [field]: () => `${field} + 1` })
				.where("id = :id", { id: 1 })
				.execute(),
		);
	}

	async alreadyChecked(sessionId: string, windowStartedAt: string) {
		const row = await this.db.read((manager) =>
			manager.findOneBy(KitSessionReconcileCheckedEntity, {
				session_id: sessionId,
				window_started_at: windowStartedAt,
			}),
		);
		return Boolean(row);
	}

	markChecked(sessionId: string, windowStartedAt: string) {
		return this.db.insertEntityIfAbsent(
			KitSessionReconcileCheckedEntity,
			{ session_id: sessionId, window_started_at: windowStartedAt },
			["session_id"],
		);
	}

	readPending(sessionId: string) {
		return this.db.read((manager) => manager.findOneBy(KitSessionReconcilePendingEntity, { session_id: sessionId }));
	}

	savePending(row: {
		session_id: string;
		reason: string;
		noted_at: string;
		checked_at: string | null;
		stay_nights: number;
	}) {
		return this.db.write((manager) => manager.save(KitSessionReconcilePendingEntity, row));
	}

	updatePendingReason(sessionId: string, reason: string) {
		return this.db.write((manager) =>
			manager.update(KitSessionReconcilePendingEntity, { session_id: sessionId }, { reason }),
		);
	}

	deletePending(sessionId: string) {
		return this.db.write((manager) => manager.delete(KitSessionReconcilePendingEntity, { session_id: sessionId }));
	}

	async readSession(sessionId: string) {
		const row = await this.db.read((manager) => manager.findOneBy(KitSessionsEntity, { session_id: sessionId }));
		return row?.session_id ? row : null;
	}

	async deleting(sessionId: string) {
		const row = await this.db.read((manager) =>
			manager.findOneBy(KitSessionDeletionsEntity, { session_id: sessionId }),
		);
		return row?.stage === "deleting" || row?.stage === "uncertain";
	}

	async listPending(windowStartedAt: string, limit: number) {
		const rows = await this.db.read((manager) =>
			manager
				.createQueryBuilder(KitSessionReconcilePendingEntity, "pending")
				.innerJoin(KitSessionsEntity, "session", "session.session_id = pending.session_id")
				.leftJoin(KitSessionDeletionsEntity, "deletion", "deletion.session_id = pending.session_id")
				.select("pending.session_id", "session_id")
				.where("pending.reason <> :gap", { gap: "gap" })
				.andWhere("session.purpose = :purpose", { purpose: "experience" })
				.andWhere("(deletion.stage IS NULL OR deletion.stage NOT IN (:...blocked))", { blocked: BLOCKED })
				.andWhere(
					`pending.session_id NOT IN ${manager
						.createQueryBuilder()
						.subQuery()
						.select("checked.session_id")
						.from(KitSessionReconcileCheckedEntity, "checked")
						.where("checked.window_started_at = :window")
						.getQuery()}`,
				)
				.setParameter("window", windowStartedAt)
				.orderBy("CASE WHEN pending.checked_at IS NULL THEN 0 ELSE 1 END", "ASC")
				.addOrderBy("pending.checked_at", "ASC")
				.addOrderBy("pending.noted_at", "ASC")
				.addOrderBy("pending.session_id", "ASC")
				.limit(limit)
				.getRawMany<{ session_id: string }>(),
		);
		return rows.map((row) => row.session_id);
	}

	async listGaps(windowStartedAt: string, limit: number) {
		const rows = await this.db.read((manager) =>
			manager
				.createQueryBuilder(KitSessionReconcilePendingEntity, "pending")
				.select("pending.session_id", "session_id")
				.where("pending.reason = :gap", { gap: "gap" })
				.andWhere(
					`pending.session_id NOT IN ${manager
						.createQueryBuilder()
						.subQuery()
						.select("checked.session_id")
						.from(KitSessionReconcileCheckedEntity, "checked")
						.where("checked.window_started_at = :window")
						.getQuery()}`,
				)
				.setParameter("window", windowStartedAt)
				.orderBy("pending.session_id", "ASC")
				.limit(limit)
				.getRawMany<{ session_id: string }>(),
		);
		return rows.map((row) => row.session_id);
	}

	listDirty(progress: ReconcileProgress, windowStartedAt: string, limit: number, createdBefore?: string) {
		const segment = (progress.cursor_dirty_segment as DirtySegment) || "event_id_null";
		return this.listSessions(
			windowStartedAt,
			limit,
			progress.cursor_session_id,
			(query) => {
				if (segment === "event_id_null") query.andWhere("session.messages_synced_event_id IS NULL");
				if (segment === "epoch_null") {
					query
						.andWhere("session.messages_synced_event_id IS NOT NULL")
						.andWhere("session.messages_synced_epoch IS NULL");
				}
				if (segment === "epoch_empty") {
					query.andWhere("session.messages_synced_event_id IS NOT NULL").andWhere("session.messages_synced_epoch = ''");
				}
			},
			createdBefore,
		);
	}

	listRecent(
		progress: ReconcileProgress,
		windowStartedAt: string,
		recentSince: string,
		limit: number,
		createdBefore?: string,
	) {
		const segment = (progress.cursor_recent_segment as RecentSegment) || "last_event_at";
		return this.listSessions(
			windowStartedAt,
			limit,
			progress.cursor_session_id,
			(query) => {
				if (segment === "last_event_at") query.andWhere("session.last_event_at >= :since", { since: recentSince });
				else
					query
						.andWhere("session.last_event_at IS NULL")
						.andWhere("session.created_at >= :since", { since: recentSince });
			},
			createdBefore,
		);
	}

	listRest(progress: ReconcileProgress, windowStartedAt: string, recentSince: string, limit: number) {
		const cursor = progress.phase === "rest" ? progress.cursor_session_id : progress.rest_cursor_session_id;
		return this.listSessions(windowStartedAt, limit, cursor, (query) => {
			query
				.andWhere("session.messages_synced_event_id IS NOT NULL")
				.andWhere("session.messages_synced_epoch IS NOT NULL")
				.andWhere("session.messages_synced_epoch <> ''")
				.andWhere(
					"((session.last_event_at IS NOT NULL AND session.last_event_at < :since) OR (session.last_event_at IS NULL AND session.created_at < :since))",
					{ since: recentSince },
				);
		});
	}

	private async listSessions(
		windowStartedAt: string,
		limit: number,
		cursor: string | null,
		filter: (query: SelectQueryBuilder<KitSessionsEntity>) => void,
		createdBefore?: string,
	) {
		const rows = await this.db.read(async (manager) => {
			const query = manager
				.createQueryBuilder(KitSessionsEntity, "session")
				.leftJoin(KitSessionDeletionsEntity, "deletion", "deletion.session_id = session.session_id")
				.select("session.session_id", "session_id")
				.where("session.purpose = :purpose", { purpose: "experience" })
				.andWhere("(deletion.stage IS NULL OR deletion.stage NOT IN (:...blocked))", { blocked: BLOCKED })
				.andWhere(
					`session.session_id NOT IN ${manager
						.createQueryBuilder()
						.subQuery()
						.select("pending.session_id")
						.from(KitSessionReconcilePendingEntity, "pending")
						.getQuery()}`,
				)
				.andWhere(
					`session.session_id NOT IN ${manager
						.createQueryBuilder()
						.subQuery()
						.select("checked.session_id")
						.from(KitSessionReconcileCheckedEntity, "checked")
						.where("checked.window_started_at = :window")
						.getQuery()}`,
				)
				.setParameter("window", windowStartedAt);
			filter(query);
			if (createdBefore) query.andWhere("session.created_at < :createdBefore", { createdBefore });
			if (cursor) query.andWhere("session.session_id > :cursor", { cursor });
			return query.orderBy("session.session_id", "ASC").limit(limit).getRawMany<{ session_id: string }>();
		});
		return rows.map((row) => row.session_id);
	}

	async clearPreviousChecked(windowStartedAt: string) {
		await this.db.write((manager) =>
			manager
				.createQueryBuilder()
				.delete()
				.from(KitSessionReconcileCheckedEntity)
				.where("window_started_at <> :window", { window: windowStartedAt })
				.execute(),
		);
	}
}

export async function clearReconcileSessionRows(write: StoreDatabase["write"], sessionId: string) {
	await write((manager) => manager.delete(KitSessionReconcilePendingEntity, { session_id: sessionId }));
	await write((manager) => manager.delete(KitSessionReconcileCheckedEntity, { session_id: sessionId }));
}
