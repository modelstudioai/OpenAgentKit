import { Column, Entity, PrimaryColumn } from "typeorm";

@Entity("kit_usage_limit_agent_days_legacy")
export class KitUsageLimitAgentDaysLegacyEntity {
	@PrimaryColumn("text")
	declare agent_slug: string;

	@PrimaryColumn("text")
	declare day: string;

	@Column("integer", { default: 0 })
	declare tokens: number;

	@Column("real", { default: 0 })
	declare active_seconds: number;
}
