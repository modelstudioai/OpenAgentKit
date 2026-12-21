import { Column, Entity, PrimaryColumn } from "typeorm";

/** A 批次按原部署实际生效的配置留存准入依据，不存密钥和令牌。 */
@Entity("kit_auth_baseline")
export class KitAuthBaselineEntity {
	@PrimaryColumn("varchar", { length: 32 })
	declare scope: string;

	@Column("varchar", { length: 32 })
	declare policy: "legacy_dual" | "standard" | "unreviewed";

	@Column("varchar", { length: 64, nullable: true })
	declare policy_hash: string | null;
}
