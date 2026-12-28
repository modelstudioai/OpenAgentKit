import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { onTestFinished } from "vitest";
import { migrateSqliteSchema } from "../../src/store/db.ts";
import { testConfig } from "./config.ts";
import { createKitServices } from "./services.ts";
import { seedUsageMember } from "./usage-member.ts";

/** 保留真实的会话和用量服务；各用例独立控制 Provider 的事件与回执。 */
export async function localToolSession(member = true) {
	const db = new DatabaseSync(":memory:");
	await migrateSqliteSchema(db);
	const services = createKitServices(testConfig({ KIT_GATEWAY: "mock", KIT_DATA_DIR: tmpdir() }), db);
	onTestFinished(async () => {
		await services.close();
		if (db.isOpen) db.close();
	});
	if (member) {
		const now = new Date().toISOString();
		await seedUsageMember(
			db,
			{
				member_id: "owner",
				username: "owner",
				display_name: "Owner",
				has_password: true,
				status: "active",
				created_at: now,
				updated_at: now,
			},
			"unused",
		);
	}
	const create = async () =>
		(
			await services.sessions.create({
				subjectId: "owner",
				agentSlug: "assistant",
				remoteAgentId: "agent_mock_assistant",
			})
		).session_id;
	return { db, services, id: await create(), create };
}
