import { Column, Entity, ForeignKey, PrimaryColumn, Unique } from "typeorm";
import { KitMembersEntity } from "./kit-members.entity.ts";

@Entity("kit_oidc_member_bindings")
@Unique(["issuer_key", "member_id"])
@ForeignKey(() => KitMembersEntity, ["member_id"], ["member_id"])
export class KitOidcMemberBindingsEntity {
	@PrimaryColumn("text")
	declare subject_key: string;

	@Column("text")
	declare issuer_key: string;

	/** NULL 保留管理员已解绑的 subject，只有管理员能够重新绑定。 */
	@Column("text", { nullable: true })
	declare member_id: string | null;

	@Column("text")
	declare subject: string;

	@Column("text")
	declare bound_at: string;

	/** 发起首次绑定的已验签 token 可以立即使用；手工绑定继续按签发时间判断。 */
	@Column("text", { nullable: true })
	declare onboarding_token_hash: string | null;
}
