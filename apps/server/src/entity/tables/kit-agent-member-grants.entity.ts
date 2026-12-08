import type { AgentPermission } from "@openagentkit/sdk/protocol";
import { Check, Column, Entity, ForeignKey, Index, PrimaryColumn } from "typeorm";
import { CatalogAgentsEntity } from "./catalog-agents.entity.ts";
import { KitMembersEntity } from "./kit-members.entity.ts";

@Entity("kit_agent_member_grants")
@Index("idx_agent_member_grants_member", ["member_id", "catalog_entry_id"])
@ForeignKey(() => CatalogAgentsEntity, ["catalog_entry_id"], ["id"])
@ForeignKey(() => KitMembersEntity, ["member_id"], ["member_id"])
@Check("permission IN ('read', 'use')")
export class KitAgentMemberGrantsEntity {
	@PrimaryColumn("text")
	declare catalog_entry_id: string;

	@PrimaryColumn("text")
	declare member_id: string;

	@Column("varchar", { length: 4 })
	declare permission: AgentPermission;
}
