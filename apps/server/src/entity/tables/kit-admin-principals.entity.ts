import { Check, Column, Entity, ForeignKey, PrimaryColumn, Unique } from "typeorm";
import { KitMembersEntity } from "./kit-members.entity.ts";

/** 同一个管理员账号的所有凭据共用主体，解除绑定也不释放主体。 */
@Entity("kit_admin_principals")
@Unique(["subject"])
@ForeignKey(() => KitMembersEntity, ["member_id", "type"], ["member_id", "type"])
@Check("type = 'admin'")
export class KitAdminPrincipalsEntity {
	@PrimaryColumn("varchar", { length: 128 })
	declare member_id: string;

	@Column("varchar", { length: 16, default: "admin" })
	declare type: "admin";

	@Column("varchar", { length: 75 })
	declare subject: string;
}
