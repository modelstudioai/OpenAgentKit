import { Check, Column, Entity, Index } from "typeorm";

@Entity("kit_session_message_jobs")
@Index("idx_session_message_jobs_due", ["status", "available_at", "created_at"])
@Index("idx_session_message_jobs_session", ["session_id", "status"])
@Check("status IN ('queued', 'running', 'succeeded', 'failed', 'skipped', 'merged')")
export class KitSessionMessageJobsEntity {
	@Column({ type: "text", primary: true, nullable: true })
	declare job_id: string | null;

	@Column({ type: "text", unique: true })
	declare webhook_id: string;

	@Column("text")
	declare session_id: string;

	@Column("text")
	declare trigger_type: string;

	@Column("text")
	declare status: string;

	@Column("integer", { default: 0 })
	declare attempts: number;

	@Column("text")
	declare available_at: string;

	@Column("text", { nullable: true })
	declare lease_until: string | null;

	@Column("integer", { default: 0 })
	declare generation: number;

	@Column("text", { nullable: true })
	declare merged_into_job_id: string | null;

	@Column("text", { nullable: true })
	declare page_token: string | null;

	@Column("integer", { default: 0 })
	declare pages_written: number;

	@Column("integer", { default: 0 })
	declare stored_bytes: number;

	@Column("text", { nullable: true })
	declare error_code: string | null;

	@Column("text")
	declare created_at: string;

	@Column("text")
	declare updated_at: string;
}
