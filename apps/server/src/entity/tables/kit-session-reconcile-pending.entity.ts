import { Check, Column, Entity, Index } from "typeorm";

@Entity("kit_session_reconcile_pending")
@Index("idx_reconcile_pending_rotate", ["reason", "checked_at", "noted_at", "session_id"])
@Check("reason IN ('running', 'requires_action', 'unsettled', 'check_failed', 'syncing', 'unscanned', 'gap')")
export class KitSessionReconcilePendingEntity {
	@Column({ type: "text", primary: true, nullable: true })
	declare session_id: string | null;

	@Column("text")
	declare reason: string;

	@Column("text")
	declare noted_at: string;

	@Column("text", { nullable: true })
	declare checked_at: string | null;

	@Column("integer", { default: 1 })
	declare stay_nights: number;
}
