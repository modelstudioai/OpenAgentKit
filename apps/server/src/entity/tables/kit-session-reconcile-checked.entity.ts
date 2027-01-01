import { Column, Entity, Index } from "typeorm";

@Entity("kit_session_reconcile_checked")
@Index("idx_reconcile_checked_window", ["window_started_at", "session_id"])
export class KitSessionReconcileCheckedEntity {
	@Column({ type: "text", primary: true, nullable: true })
	declare session_id: string | null;

	@Column("text")
	declare window_started_at: string;
}
