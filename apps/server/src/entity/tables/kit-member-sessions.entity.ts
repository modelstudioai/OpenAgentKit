import { Column, Entity, Index } from "typeorm";

@Entity("kit_member_sessions")
@Index("idx_member_sessions_oidc", ["oidc_subject_key"])
@Index("idx_member_sessions_expiry", ["expires_at"])
@Index("idx_member_sessions_member", ["member_id"])
export class KitMemberSessionsEntity {
	@Column({ type: "text", primary: true, nullable: true })
	declare token_hash: string | null;

	@Column("text")
	declare member_id: string;

	@Column("integer", { nullable: true })
	declare authorization_version: number | null;

	@Column("text")
	declare created_at: string;

	@Column("text")
	declare expires_at: string;

	/** 旧版会话两列均为空，保持升级前的 Bearer 和固定到期时间。 */
	@Column("text", { nullable: true })
	declare login_method: "password" | "oidc" | null;

	@Column("text", { nullable: true })
	declare transport: "bearer" | "cookie" | null;

	@Column("text", { nullable: true })
	declare oidc_subject_key: string | null;

	@Column("text", { nullable: true })
	declare oidc_bound_at: string | null;
}
