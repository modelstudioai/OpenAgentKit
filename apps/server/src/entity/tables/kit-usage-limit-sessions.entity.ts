import { Column, Entity, Index } from "typeorm";

@Entity("kit_usage_limit_sessions")
@Index("idx_usage_limit_sessions_member", ["member_id"])
export class KitUsageLimitSessionsEntity {
	@Column({ type: "text", primary: true, nullable: true })
	declare session_id: string | null;

	@Column("text")
	declare member_id: string;

	@Column("integer", { nullable: true })
	declare input_tokens: number | null;

	@Column("integer", { nullable: true })
	declare output_tokens: number | null;

	@Column("real", { nullable: true })
	declare active_seconds: number | null;

	@Column("text", { nullable: true })
	declare admission_month: string | null;

	@Column("text", { nullable: true })
	declare captured_at: string | null;

	@Column("text", { nullable: true })
	declare admission_day: string | null;

	@Column("text", { nullable: true })
	declare events_from: string | null;

	@Column("text", { nullable: true })
	declare synced_until: string | null;

	@Column("integer", { default: 0 })
	declare sync_pending: number;

	@Column("integer", { nullable: true })
	declare expected_input: number | null;

	@Column("integer", { nullable: true })
	declare expected_output: number | null;

	@Column("text", { nullable: true })
	declare gap_from: string | null;

	@Column("text", { nullable: true })
	declare gap_until: string | null;

	@Column("integer", { default: 0 })
	declare legacy_gap: number;
}
