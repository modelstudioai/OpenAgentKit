import { Column, Entity, ForeignKey } from "typeorm";
import { KitResourceDraftsEntity } from "./kit-resource-drafts.entity.ts";
import { KitTemplatesEntity } from "./kit-templates.entity.ts";

@Entity("kit_workstation_drafts")
@ForeignKey(() => KitResourceDraftsEntity, ["draft_id"], ["draft_id"], { onDelete: "CASCADE" })
@ForeignKey(() => KitTemplatesEntity, ["template_id"], ["template_id"], { onDelete: "SET NULL" })
export class KitWorkstationDraftsEntity {
	@Column({ type: "text", primary: true })
	declare draft_id: string;

	@Column("text")
	declare name: string;

	@Column("text", { nullable: true })
	declare remote_environment_id: string | null;

	@Column("text", { nullable: true, unique: true })
	declare template_id: string | null;
}
