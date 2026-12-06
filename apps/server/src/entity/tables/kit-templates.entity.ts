import { Check, Column, Entity, Index } from "typeorm";

@Entity("kit_templates")
@Index("idx_templates_created", ["created_at", "template_id"])
@Index("idx_kit_templates_name_active", ["name"], { unique: true, where: "deleted_at IS NULL" })
@Check("version > 0")
export class KitTemplatesEntity {
	@Column({ type: "text", primary: true, nullable: true })
	declare template_id: string | null;

	@Column("text")
	declare name: string;

	@Column("text")
	declare remote_agent_id: string;

	@Column("text")
	declare remote_agent_name: string;

	@Column("text")
	declare config_json: string;

	@Column("text")
	declare created_at: string;

	@Column("integer", { default: 1 })
	declare version: number;

	@Column("text", { default: "" })
	declare updated_at: string;

	@Column("text", { nullable: true })
	declare deleted_at: string | null;
}
