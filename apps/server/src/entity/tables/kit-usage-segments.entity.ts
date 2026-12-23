import { Column, Entity, Index, PrimaryColumn } from "typeorm";

/** 仅保存正式运行区间的计量凭据。主键由会话和运行区间生成，实时事件与历史共用。 */
@Entity("kit_usage_segments")
@Index("idx_usage_segments_session", ["session_id", "start_at"])
export class KitUsageSegmentsEntity {
	@PrimaryColumn("text")
	declare hash: string;

	@Column("text")
	declare session_id: string;

	@Column("text")
	declare request_key: string;

	@Column("text")
	declare start_at: string;

	@Column("text")
	declare end_at: string;

	@Column("real")
	declare runtime_ms: number;
}
