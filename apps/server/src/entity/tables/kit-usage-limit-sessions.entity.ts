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

	/** 第一条采用事件时长计量的独立请求。旧请求及其审批续执行保持为空。 */
	@Column("text", { nullable: true })
	declare duration_from: string | null;

	@Column("text", { nullable: true })
	declare duration_synced_until: string | null;

	/** 累计基线加上此后已经入账的正式与暂记时长，允许领先于远端快照。 */
	@Column("real", { nullable: true })
	declare duration_expected: number | null;

	@Column("text", { nullable: true })
	declare duration_base_at: string | null;

	@Column("integer", { default: 0 })
	declare duration_pending: number;

	@Column("integer", { default: 0 })
	declare duration_revision: number;
}
