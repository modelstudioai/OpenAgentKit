import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from "typeorm";
import { type KitAccountType, KitMembersEntity } from "./kit-members.entity.ts";

@Entity("kit_oidc_member_bindings")
@Unique(["issuer_key", "member_id"])
@ForeignKey(() => KitMembersEntity, ["member_id", "type"], ["member_id", "type"])
@Check("type IN ('member', 'admin')")
export class KitOidcMemberBindingsEntity {
	@PrimaryColumn("text")
	declare subject_key: string;

	@PrimaryColumn("varchar", { length: 16, default: "member" })
	declare type: KitAccountType;

	@Column("text")
	declare issuer_key: string;

	/** 员工解绑时保留身份记录并将 member_id 置空。 */
	@Column("text", { nullable: true })
	declare member_id: string | null;

	@Column("text")
	declare subject: string;

	@Column("text")
	declare bound_at: string;

	/** 主动撤销后拒绝重新自助开户，区别于历史遗留的空绑定。 */
	@Column("varchar", { length: 30, nullable: true })
	declare revoked_at: string | null;

	/** 发起首次绑定的已验签 token 可以立即使用；手工绑定继续按签发时间判断。 */
	@Column("text", { nullable: true })
	declare onboarding_token_hash: string | null;
}
