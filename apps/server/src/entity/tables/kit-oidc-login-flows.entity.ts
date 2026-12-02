import { Column, Entity, Index, PrimaryColumn } from "typeorm";

/** 浏览器登录交易短时保存 PKCE 种子和 nonce，换码验证后可转入待绑定状态。 */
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
