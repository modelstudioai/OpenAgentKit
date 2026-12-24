import { Check, Column, Entity, Index } from "typeorm";

@Entity("kit_sessions")
@Index("idx_sessions_entry", ["catalog_entry_id"])
@Index("idx_debug_sessions_project", ["purpose", "subject_id", "project_name", "agent_key", "created_at"])
@Index("idx_sessions_subject", ["purpose", "subject_id", "created_at"])
@Index("idx_sessions_purpose_id", ["purpose", "session_id"])
@Index("idx_sessions_purpose_last_event", ["purpose", "last_event_at"])
@Index("idx_sessions_purpose_created", ["purpose", "created_at"])
@Index("idx_sessions_purpose_event_id", ["purpose", "messages_synced_event_id", "session_id"])
@Index("idx_sessions_purpose_epoch", ["purpose", "messages_synced_epoch", "session_id"])
@Check("purpose IN ('experience', 'admin_debug')")
@Check("debug_source IN ('project', 'template')")
@Check(
	"(purpose = 'experience' AND agent_slug IS NOT NULL AND debug_source IS NULL)\n    OR (purpose = 'admin_debug' AND agent_slug IS NULL AND remote_agent_id IS NOT NULL AND debug_source IS NOT NULL AND\n      ((debug_source = 'project' AND project_name IS NOT NULL AND agent_key IS NOT NULL)\n        OR (debug_source = 'template' AND project_name IS NULL AND agent_key IS NULL)))",
)
export class KitSessionsEntity {
	@Column({ type: "text", primary: true, nullable: true })
	declare session_id: string | null;

	@Column("text")
	declare subject_id: string;

	@Column("text", { default: "experience" })
	declare purpose: string;

	@Column("text", { nullable: true })
	declare agent_slug: string | null;

	@Column("text", { nullable: true })
	declare remote_agent_id: string | null;

	@Column("text", { nullable: true })
	declare project_name: string | null;

	@Column("text", { nullable: true })
	declare agent_key: string | null;

	@Column("text", { nullable: true })
	declare project_revision: string | null;

	@Column("integer", { nullable: true })
	declare source_dirty: number | null;

	@Column("text", { nullable: true })
	declare title: string | null;

	@Column("text", { nullable: true })
	declare status: string | null;

	@Column("text")
	declare created_at: string;

	@Column("text", { nullable: true })
	declare last_event_at: string | null;

	/** 离开 running 时封存的 last_event_at；供同步代号对照。 */
	@Column("text", { nullable: true })
	declare idle_epoch: string | null;

	/** 当前副本发布版本，含同步代次、随机标识和有序编号摘要。存量时间戳在下次完整同步时替换。 */
	@Column("text", { nullable: true })
	declare messages_synced_epoch: string | null;

	/** 上次完整副本时云上最后一条 event id；打开历史用它核对，不读 Mongo 末尾。 */
	@Column("text", { nullable: true })
	declare messages_synced_event_id: string | null;

	@Column("text", { nullable: true })
	declare files_json: string | null;

	@Column("text", { nullable: true })
	declare debug_source: string | null;

	@Column("text", { nullable: true })
	declare remote_environment_id: string | null;

	@Column("text", { nullable: true })
	declare runtime_json: string | null;

	@Column("text", { nullable: true })
	declare message_files_json: string | null;

	@Column("text", { nullable: true })
	declare catalog_entry_id: string | null;
}
