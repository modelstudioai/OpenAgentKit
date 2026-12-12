import { Check, Column, Entity, Index, Unique } from "typeorm";

export type KitAccountType = "member" | "admin";

@Entity("kit_members")
@Index("idx_members_created", ["created_at", "member_id"])
@Unique(["type", "username"])
@Unique(["member_id", "type"])
@Check("(auth_type = 'local' AND password_hash IS NOT NULL) OR (auth_type = 'oidc' AND password_hash IS NULL)")
@Check("status IN ('active', 'disabled')")
@Check("type IN ('member', 'admin')")
export class KitMembersEntity {
	@Column({ type: "text", primary: true, nullable: true })
	declare member_id: string | null;

	@Column("varchar", { length: 16, default: "member" })
	declare type: KitAccountType;

	@Column({ type: "text", collation: "NOCASE" })
	declare username: string;

	@Column("text")
	declare display_name: string;

	@Column("text", { nullable: true })
	declare email: string | null;

	@Column({ type: "text", nullable: true, select: false, insert: false, update: false })
	declare auth_type: string | null;

	@Column("text")
	declare status: string;

	@Column("text", { nullable: true })
	declare password_hash: string | null;

	@Column("integer", { default: 1 })
	declare authorization_version: number;

	@Column("text")
	declare created_at: string;

	@Column("text")
	declare updated_at: string;
}
