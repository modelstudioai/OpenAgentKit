import { Column, Entity, PrimaryColumn } from "typeorm";

@Entity("kit_usage_calendar")
export class KitUsageCalendarEntity {
	@PrimaryColumn("text")
	declare id: string;

	@Column("text")
	declare cutover_at: string;

	@Column("text", { nullable: true })
	declare activated_at: string | null;
}
