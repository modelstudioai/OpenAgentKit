import { Column, Entity, Index, PrimaryColumn } from "typeorm";

/** 浏览器登录交易：短时保存一次性 PKCE 种子，领取后可转入待绑定的已验证身份。 */
@Entity("kit_oidc_login_flows")
@Index("idx_oidc_login_flows_expiry", ["expires_at"])
export class KitOidcLoginFlowsEntity {
	@PrimaryColumn("varchar", { length: 64 })
	declare flow_hash: string;

	@Column("text")
	declare redirect_uri: string;

	@Column("text")
	declare stage: "started" | "exchanging" | "onboarding";

	@Column("text")
	declare expires_at: string;

	@Column("text", { nullable: true })
	declare proof_json: string | null;
}
