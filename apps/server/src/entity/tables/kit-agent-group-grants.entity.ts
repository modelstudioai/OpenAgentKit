import type { AgentPermission } from "@openagentkit/sdk/protocol";
import { Check, Column, Entity, ForeignKey, Index, PrimaryColumn } from "typeorm";
import { CatalogAgentsEntity } from "./catalog-agents.entity.ts";
import { KitGroupsEntity } from "./kit-groups.entity.ts";

@Entity("kit_agent_group_grants")
@Index("idx_agent_group_grants_group", ["group_id", "catalog_entry_id"])
@ForeignKey(() => CatalogAgentsEntity, ["catalog_entry_id"], ["id"])
@ForeignKey(() => KitGroupsEntity, ["group_id"], ["group_id"])
@Check("permission IN ('read', 'use')")
export class KitAgentGroupGrantsEntity {
	@PrimaryColumn("text")
	declare catalog_entry_id: string;

	@PrimaryColumn("text")
	declare group_id: string;

	@Column("varchar", { length: 4 })
	declare permission: AgentPermission;
}
