import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { ANONYMOUS_COOKIE } from "../src/identity/types.ts";
import { createKitServices } from "../src/services/index.ts";
import { openDatabase } from "../src/store/db.ts";

it("MA 只向建会话时已获授权的本地成员登记工具，隔离旧会话、访客和管理员调试", async () => {
	const dataDir = mkdtempSync(join(tmpdir(), "kit-ma-grants-"));
	const roots = new Map<string, { root: string }>();
	const config = loadConfig({
		KIT_DATA_DIR: dataDir,
		KIT_GATEWAY: "sdk",
		KIT_AUTH_MODE: "anonymous",
		BAILIAN_API_KEY: "fixture-token",
		BAILIAN_BASE_URL: "https://ma.example.test/api/v1/agentstudio",
		ADMIN_TOKEN: "fixture-admin",
	});
	config.maChatFileRoots = new Map([["catalog", { members: roots }]]);
	const services = createKitServices(config, openDatabase(dataDir));
	try {
		const app = createApp(services);
		const gateway = vi.spyOn(services.gateway, "createSession").mockImplementation(async () => ({
			session_id: randomUUID(),
			status: "idle",
		}));
		const agent = { agent_id: "agent_native", name: "原生智能体" };
		vi.spyOn(services.gateway, "listRemoteAgents").mockResolvedValue([agent]);
		await services.catalog.upsert({ slug: "catalog", display_name: agent.name, remote_agent_id: agent.agent_id });
		await services.catalog.setStatus("catalog", "listed");
		async function member(username: string) {
			const password = "Member!Fixture2026";
			const { member } = await services.members.create(
				{
					username,
					display_name: username,
					auth_type: "local",
					password_mode: "custom",
					password,
				},
				"admin:fixture",
			);
			const token = await services.memberAuth.login({ username, password });
			return { id: member.member_id, headers: { authorization: `Bearer ${token.access_token}` } };
		}
		async function create(headers: Record<string, string>, debug = false) {
			const response = await app.request(debug ? "/api/admin/debug/sessions" : "/api/kit/sessions", {
				method: "POST",
				headers: { "content-type": "application/json", "x-kit-protocol-version": PROTOCOL_VERSION, ...headers },
				body: JSON.stringify(debug ? { remote_agent_id: agent.agent_id } : { agent_slug: "catalog" }),
			});
			const { data } = (await response.json()) as { data: { session_id: string } };
			expect(response.status).toBe(201);
			expect(data).not.toHaveProperty("ma_local_tools");
			return data.session_id;
		}
		const owner = await member("owner");
		const other = await member("other-member");
		const before = await create(owner.headers);
		roots.set(owner.id, { root: dataDir });
		const granted = await create(owner.headers);
		const denied = await create(other.headers);
		// 即使配置中写入一个与访客 cookie 相同的键，访客仍没有本地成员会话。
		roots.set("visitor-fixture", { root: dataDir });
		const visitor = await create({ cookie: `${ANONYMOUS_COOKIE}=visitor-fixture` });
		const debug = await create({ authorization: "Bearer fixture-admin" }, true);
		const allowed = ["local_glob", "local_grep", "local_read"];
		expect(gateway.mock.calls.map(([input]) => input.maLocalTools?.map((tool) => tool.name))).toEqual([
			undefined,
			allowed,
			undefined,
			undefined,
			undefined,
		]);
		expect((await services.sessionIndex.get(granted))?.ma_local_tools).toEqual(allowed);
		for (const id of [before, denied, visitor]) {
			expect((await services.sessionIndex.get(id))?.ma_local_tools).toEqual([]);
		}
		expect(await services.sessionIndex.get(debug)).toBeNull();
		expect(await services.sessionIndex.getForSubject(granted, other.id)).toBeNull();
		const response = await app.request(`/api/kit/sessions/${granted}/stream`, {
			headers: { ...other.headers, "x-kit-protocol-version": PROTOCOL_VERSION },
		});
		expect(response.status).toBe(404);
	} finally {
		await services.close();
		rmSync(dataDir, { recursive: true, force: true });
	}
});
