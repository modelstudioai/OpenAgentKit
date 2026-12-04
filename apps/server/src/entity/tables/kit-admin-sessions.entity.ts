import { Column, Entity, Index, PrimaryColumn } from "typeorm";

@Entity("kit_admin_sessions")
@Index("idx_admin_sessions_expiry", ["expires_at"])
export class KitAdminSessionsEntity {
	@PrimaryColumn("varchar", { length: 64 })
	declare token_hash: string;

	@Column("varchar", { length: 75 })
	declare subject: string;

	@Column("varchar", { length: 30 })
	declare expires_at: string;
}
