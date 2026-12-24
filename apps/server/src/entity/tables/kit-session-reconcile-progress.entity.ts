import { Check, Column, Entity } from "typeorm";

@Entity("kit_session_reconcile_progress")
@Check("id = 1")
@Check("status IN ('idle', 'running', 'paused', 'done')")
export class KitSessionReconcileProgressEntity {
	@Column({ type: "integer", primary: true, nullable: true })
	declare id: number | null;

	@Column("text")
	declare status: string;

	@Column("text", { nullable: true })
	declare phase: string | null;

	@Column("text", { nullable: true })
	declare cursor_session_id: string | null;

	@Column("text", { nullable: true })
	declare cursor_dirty_segment: string | null;

	@Column("text", { nullable: true })
	declare cursor_recent_segment: string | null;

	@Column("text", { nullable: true })
	declare rest_cursor_session_id: string | null;

	@Column("text", { nullable: true })
	declare window_started_at: string | null;

	@Column("integer", { default: 0 })
	declare checked_count: number;

	@Column("integer", { default: 0 })
	declare queued_count: number;

	@Column("integer", { default: 0 })
	declare skipped_count: number;

	@Column("integer", { default: 0 })
	declare pending_count: number;

	@Column("integer", { default: 0 })
	declare pending_checked_count: number;

	@Column("text", { nullable: true })
	declare heartbeat_at: string | null;

	@Column("text", { nullable: true })
	declare started_at: string | null;

	@Column("text", { nullable: true })
	declare finished_at: string | null;

	@Column("text", { nullable: true })
	declare last_error: string | null;
}
