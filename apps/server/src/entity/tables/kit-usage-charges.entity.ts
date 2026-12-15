import { Column, Entity, Index, PrimaryColumn } from "typeorm";

/** 仅保留用量凭据，hash 是会话与模型结束事件标识的联合摘要。 */
@Entity("kit_usage_charges")
@Index("idx_usage_charges_session_day", ["session_id", "day"])
export class KitUsageChargesEntity {
	@PrimaryColumn("text")
	declare hash: string;

	@Column("text")
	declare session_id: string;

	@Column("text")
	declare member_id: string;

	@Column("text", { nullable: true })
	declare catalog_entry_id: string | null;

	@Column("text")
	declare day: string;

	@Column("integer")
	declare input_tokens: number;

	@Column("integer")
	declare output_tokens: number;
}
