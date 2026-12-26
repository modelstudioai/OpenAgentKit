import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { clarificationFunction, kitLocalFunctions } from "@openagentkit/sdk/protocol";
import {
	ApiError,
	archiveCloudAgent,
	getRemoteAgent,
	listRemoteAgents,
	type ProjectRuntimeContext,
} from "@openagentpack/sdk";
import { parseDocument } from "yaml";
import type { KitRuntimeServices } from "../../src/app-env.ts";

type Tag = { prefix: string; kit: string };
type Identity = Tag & { project: string; resource: string };
const admin = "live-admin";
const expected = [...kitLocalFunctions(), clarificationFunction()];

/** 只在临时 SQLite 的本次草稿中补充 live 标记。表单未开放 metadata，计划、令牌和发布均走真实服务。 */
function tagFixture(db: DatabaseSync, tag: Identity, revision: string) {
	const row = db
		.prepare("SELECT yaml FROM kit_resource_draft_documents WHERE draft_id = ? AND revision = ?")
		.get(tag.project, revision);
	const yaml = row?.yaml;
	assert.ok(typeof yaml === "string");
	const document = parseDocument(yaml);
	assert.equal(document.getIn(["agents", tag.resource, "name"]), tag.prefix);
	const declared = JSON.stringify(document.getIn(["agents", tag.resource, "tools"]));
	assert.ok(expected.every(({ name }) => !declared.includes(name)));
	document.setIn(["agents", tag.resource, "metadata"], { kit: tag.kit, prefix: tag.prefix });
	const result = db
		.prepare(
			"UPDATE kit_resource_draft_documents SET yaml = ?, revision = revision + 1 WHERE draft_id = ? AND revision = ?",
		)
		.run(document.toString(), tag.project, revision);
	assert.equal(result.changes, 1);
}

export async function prepareAgent(
	services: KitRuntimeServices,
	db: DatabaseSync,
	metadata: Tag,
	model: string,
	instructions?: string,
) {
	const drafts = services.resourceDrafts;
	const { draft_id: project } = await drafts.create(admin);
	const actions = await drafts.resourcesFor(project, admin, "POST", "/agents");
	assert.ok(!("published" in actions));
	const created = await actions.createAgent(
		project,
		{
			base_revision: (await actions.overview(project)).project_revision,
			name: metadata.prefix,
			model,
			instructions:
				instructions ??
				"这是受控测试。用户查询本机 MCP 校验码时，先获取扩展清单，再按清单调用相应工具。只回复返回的校验码。",
			tools: { builtin: ["read"] },
		},
		admin,
	);
	const tag: Identity = { ...metadata, project, resource: created.agent.id };
	tagFixture(db, tag, created.new_revision);
	const plan = await actions.plan(project, admin);
	assert.ok(!plan.destructive && plan.diff.length === 1);
	const [change] = plan.diff;
	assert.ok(change && change.action === "create" && change.resource === `agent:${tag.resource}`);
	console.log("[live] Kit YAML 计划仅新增本次测试 Agent，声明只包含云端 read 工具");
	return {
		tag,
		async publish() {
			// 授权仅覆盖上述隔离计划。消费本次计划的一次性令牌，不自动重发。
			assert.equal(process.env.KIT_LIVE, "1");
			const { operation_id } = await actions.execute(
				project,
				{
					plan_id: plan.plan_id,
					confirm_token: plan.confirm_token,
				},
				admin,
			);
			const deadline = Date.now() + 120_000;
			for (;;) {
				const operation = await drafts.getOperation(operation_id);
				assert.ok(operation && operation.status !== "failed" && Date.now() < deadline);
				if (operation.status === "succeeded") break;
				await wait(300);
			}
			const receipt = await drafts.get(project, admin);
			assert.equal(receipt.status, "published");
			assert.equal(receipt.resources.length, 1);
			const binding = receipt.resources[0];
			assert.ok(binding?.type === "agent" && binding.id === tag.resource && binding.version);
			assert.match(binding.remote_id, /^agent_[a-zA-Z0-9_-]+$/);
			return { id: binding.remote_id, version: binding.version };
		},
	};
}

function owned(agent: { name?: string; metadata?: Record<string, string> }, tag: Identity) {
	// 百炼 SDK 以显式声明的 name 作为 agents.resource，发布回执则以本地声明 ID 作为 id。
	return (
		agent.name === tag.prefix &&
		agent.metadata?.["agents.project"] === tag.project &&
		agent.metadata["agents.resource"] === tag.prefix
	);
}

export function verifyTools(tools: unknown) {
	assert.ok(Array.isArray(tools));
	const functions = tools.filter((tool) => tool.type === "function");
	assert.equal(expected.length, 10);
	assert.equal(functions.length, expected.length);
	for (const definition of expected)
		assert.deepEqual(
			functions.find((tool) => tool.name === definition.name),
			definition,
		);
	const builtins = tools.find((tool) => tool.type === "builtin_toolkit");
	assert.ok(
		builtins?.configs?.some((tool: { name: string; enabled: boolean }) => tool.name === "read" && tool.enabled),
	);
}

async function archiveAgent(ctx: ProjectRuntimeContext, tag: Identity, id: string) {
	const before = await getRemoteAgent(ctx, id);
	assert.ok(before.id === id && owned(before, tag));
	await archiveCloudAgent(ctx, id).catch(() => undefined);
	const archived = await getRemoteAgent(ctx, id).then(
		(agent) => agent.id === id && owned(agent, tag) && (!!agent.archived_at || agent.attributes?.status === "archived"),
		(error: unknown) => ApiError.isNotFound(error),
	);
	if (!archived) {
		const page = await listRemoteAgents(ctx, { include_archived: true, limit: 100 });
		assert.ok(page.data.some((item) => item.id === id && owned(item, tag) && item.archived_at));
	}
	console.log("[live] 已核实临时 Agent 归档");
}

/** 写入结果不明时只按本批次的唯一身份查找，禁止重发创建。 */
async function findCreated(ctx: ProjectRuntimeContext, tag: Identity) {
	const page = await listRemoteAgents(ctx, { limit: 100 });
	const matches = page.data.filter((item) => owned(item, tag));
	assert.ok(matches.length <= 1);
	return matches[0]?.id;
}

export async function withPublishedAgent(
	ctx: ProjectRuntimeContext,
	prepared: Awaited<ReturnType<typeof prepareAgent>>,
	visit: (agent: string, version: number) => Promise<void>,
) {
	const { tag } = prepared;
	let id: string | undefined;
	try {
		const binding = await prepared.publish();
		id = binding.id;
		const agent = await getRemoteAgent(ctx, binding.id, { version: binding.version });
		assert.ok(agent.id === id && owned(agent, tag) && agent.version === binding.version);
		assert.ok(agent.metadata?.kit === tag.kit && agent.metadata.prefix === tag.prefix);
		verifyTools(agent.tools);
		console.log("[live] 已核对发布版本的十项 Function 名称、说明和参数，原有云端 read 工具已保留");
		await visit(binding.id, binding.version);
	} finally {
		id ??= await findCreated(ctx, tag);
		if (id) await archiveAgent(ctx, tag, id);
	}
}
