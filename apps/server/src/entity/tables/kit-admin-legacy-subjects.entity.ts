import { Column, Entity, Index, PrimaryColumn } from "typeorm";

@Entity("kit_admin_legacy_subjects")
@Index("idx_admin_legacy_subjects_admin", ["admin_subject"])
export class KitAdminLegacySubjectsEntity {
	@PrimaryColumn("varchar", { length: 32 })
	declare legacy_subject: string;

	@Column("varchar", { length: 75 })
	declare admin_subject: string;

	@Column("integer")
	declare audit_through_id: number;

	@Column("varchar", { length: 30 })
	declare applied_at: string;

	@Column("varchar", { length: 75 })
	declare applied_by: string;
}
