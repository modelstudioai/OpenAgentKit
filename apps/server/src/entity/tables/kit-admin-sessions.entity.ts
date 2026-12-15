import { Column, Entity, Index, PrimaryColumn } from "typeorm";

@Entity("kit_admin_sessions")
@Index("idx_admin_sessions_member", ["member_id"])
@Index("idx_admin_sessions_expiry", ["expires_at"])
export class KitAdminSessionsEntity {
	@PrimaryColumn("varchar", { length: 64 })
	declare token_hash: string;

	@Column("varchar", { length: 128, nullable: true })
	declare member_id: string | null;

	@Column("varchar", { length: 16, nullable: true })
	declare login_method: "password" | "oidc" | null;

	@Column("integer", { nullable: true })
	declare authorization_version: number | null;

	@Column("varchar", { length: 64, nullable: true })
	declare oidc_subject_key: string | null;

	@Column("varchar", { length: 30, nullable: true })
	declare oidc_bound_at: string | null;

	@Column("varchar", { length: 75 })
	declare subject: string;

	@Column("varchar", { length: 30 })
	declare expires_at: string;

	/** 升级前签发的会话没有创建时间，沿用签发时的到期时间。 */
	@Column("varchar", { length: 30, nullable: true })
	declare created_at: string | null;

	@Column("varchar", { length: 255, nullable: true })
	declare keycloak_sub: string | null;

	@Column("varchar", { length: 30, nullable: true })
	declare authorization_expires_at: string | null;
}
