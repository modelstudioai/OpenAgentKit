import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type PlanResponse, reconcileSnapshotHistory, type SessionEvent } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { toAgentsItemEvent, toAgentsTurnEvent } from "../src/gateway/agents-chat-events.ts";
import { type FixtureTool, kitPath, openedStream, routeTestTimeoutMs, setup } from "./fixtures/agents-chat.ts";

it(
	"本地文件工具恢复首轮待处理调用，实时回填并按调用身份跨重启去重",
	async () => {
		const { request, create, fake, fileRoot, open, headers } = await setup(true);
		const text = "本地文件内容";
		mkdirSync(join(fileRoot, "notes"));
		writeFileSync(join(fileRoot, "notes", "说明.txt"), text);
		const { session_id: id } = await create("file-first-turn");
		fake.useLegacyTools(id);
		const pending = { name: "read_local_file", call_id: "first-call", arguments: { path: "notes/说明.txt" } };
		const listCall = { name: "ls", call_id: "legacy-list", arguments: { path: "notes" } };
		const listing = JSON.stringify({ files: ["notes/说明.txt"], next_cursor: null });
		fake.requireTools(id, [pending, listCall]);
		const path = kitPath(id);
		const initial = await openedStream(await request(`${path}/stream`));
		await fake.waitForToolResult(id, "legacy-list");
		expect(fake.toolResults(id)).toEqual([
			{
				type: "agent.session.input.tool_result",
				turn_id: "turn_1",
				call_id: "first-call",
				success: true,
				output: text,
			},
			expect.objectContaining({ call_id: "legacy-list", success: true, output: listing }),
		]);
		expect(await (await request(path)).json()).toMatchObject({ data: { remote_status: "running" } });
		fake.closeStream(id);
		await initial.until((frame) => frame?.event === "error");
		await initial.close();

		const restarted = open().app;
		const resumed = await openedStream(await restarted.request(`${path}/stream`, { headers }));
		fake.useLegacyTools(id, ["ls", "read_local_file", "read"]);
		fake.requireTools(id, [
			pending,
			{ ...pending, call_id: "second-call" },
			{ ...pending, name: "read", call_id: "unprefixed-read" },
			listCall,
		]);
		await fake.waitForToolResult(id, "unprefixed-read");
		expect(fake.toolResults(id)).toEqual([
			expect.objectContaining({ call_id: "first-call", output: text }),
			expect.objectContaining({ call_id: "legacy-list", success: true, output: listing }),
			expect.objectContaining({ call_id: "second-call", output: text }),
			expect.objectContaining({ call_id: "unprefixed-read", success: true, output: expect.any(String) }),
		]);
		expect(JSON.parse(fake.toolResults(id)[3]!.output!)).toMatchObject({ content: text });
		fake.complete(id);
		await resumed.until((frame) => frame?.event === "event" && JSON.parse(frame.data).metadata?.status === "idle");
		await resumed.close();
	},
	routeTestTimeoutMs,
);

it.each(["local_ls", "kit_local_ls"])(
	"已有托管会话按登记的 %s 别名列出文件，忽略其他同名工具",
	async (legacyList) => {
		const { request, create, fake, fileRoot } = await setup(true);
		const content = "legacy hosted file";
		writeFileSync(join(fileRoot, "sample.txt"), content);
		const { session_id: id } = await create("previous-hosted-tools");
		const session = fake.inspectSession(id);
		const currentTools = session.agent!.tools;
		const previousTools = currentTools.map((tool) => ({ ...tool, name: `kit_${tool.name}` }));
		const otherList = legacyList === "local_ls" ? "kit_local_ls" : "local_ls";
		previousTools.push({ type: "function", name: legacyList });
		session.agent!.tools = [...currentTools, ...previousTools, { type: "function", name: otherList }];
		session.metadata!.kit_local_tools = JSON.stringify(previousTools.map(({ name }) => name));

		const args = { path: "sample.txt" };
		fake.requireTools(id, [
			{ name: "local_read", call_id: "provider-read", arguments: args },
			{ name: "kit_local_read", call_id: "legacy-read", arguments: args },
			{ name: otherList, call_id: "provider-list", arguments: {} },
			{ name: legacyList, call_id: "legacy-list", arguments: {} },
			{ name: legacyList, call_id: "extra-argument", arguments: { pattern: "*.txt" } },
			{ name: legacyList, call_id: "outside", arguments: { path: ".." } },
		]);
		const stream = await openedStream(await request(`${kitPath(id)}/stream`));
		await fake.waitForToolResult(id, "outside");
		const results = fake.toolResults(id);
		expect(results).toMatchObject([
			{ call_id: "legacy-read", success: true, output: expect.any(String) },
			{ call_id: "legacy-list", success: true, output: JSON.stringify({ files: ["sample.txt"], next_cursor: null }) },
			{ call_id: "extra-argument", success: false, error: expect.stringContaining("[invalid_arguments]") },
			{ call_id: "outside", success: false, error: expect.stringContaining("[out_of_scope]") },
		]);
		expect(JSON.parse(results[0]!.output!)).toMatchObject({ path: "sample.txt", content });
		fake.complete(id);
		await stream.close();
	},
	routeTestTimeoutMs,
);

it(
	"本地读取拒绝越界路径、目录外符号链接与二进制，并分页返回超长文本",
	async () => {
		const { request, create, fake, fileRoot, dataDir } = await setup(true);
		const privateFile = join(dataDir, "private.txt");
		writeFileSync(privateFile, "outside fixture marker");
		symlinkSync(privateFile, join(fileRoot, "link.txt"));
		writeFileSync(join(fileRoot, "bytes.bin"), Buffer.of(0, 255));
		writeFileSync(join(fileRoot, "large.txt"), "a".repeat(64 * 1024 + 1));
		const { session_id: id } = await create("denied-files");
		const stream = await openedStream(await request(`${kitPath(id)}/stream`));
		const paths = ["../private.txt", privateFile, "link.txt", "bytes.bin", "large.txt"];
		fake.requireTools(
			id,
			paths.map((path, index) => ({ call_id: `denied_${index}`, arguments: { path } })),
		);
		await vi.waitFor(() => {
			const results = fake.toolResults(id);
			expect(results).toHaveLength(paths.length);
			const large = results.find((result) => result.call_id === "denied_4")!;
			expect(large).toMatchObject({ success: true });
			expect(JSON.parse(large.output!)).toMatchObject({ path: "large.txt", truncated_lines: [1] });
			for (const result of results.filter((item) => item !== large)) {
				expect(result).toMatchObject({ success: false, error: expect.any(String) });
				expect(result).not.toHaveProperty("output");
			}
			expect(JSON.stringify(results)).not.toContain("outside fixture marker");
		});
		fake.complete(id);
		await stream.close();
	},
	routeTestTimeoutMs,
);

it(
	"glob 按相对路径递归分页，始终将路径限制在条目共享目录内",
	async () => {
		const { create, dataDir, fake, fileRoot, request } = await setup(true);
		const outside = join(dataDir, "private");
		mkdirSync(outside);
		writeFileSync(join(outside, "outside-only.txt"), "");
		symlinkSync(outside, join(fileRoot, "outside-link"), "dir");
		writeFileSync(join(fileRoot, ".hidden.txt"), "");
		mkdirSync(join(fileRoot, "notes"));
		const notes = Array.from({ length: 105 }, (_, index) => `notes/file-${String(index).padStart(3, "0")}.txt`);
		const expected = ["notes.txt", ...notes, "z.txt"];
		for (const name of expected) writeFileSync(join(fileRoot, name), "");
		const { session_id: id } = await create("list-files");
		const stream = await openedStream(await request(`${kitPath(id)}/stream`));
		async function resultFor(callId: string) {
			return vi.waitFor(() => {
				const result = fake.toolResults(id).find((event) => event.call_id === callId);
				expect(result).toBeDefined();
				return result!;
			});
		}
		const list = (call_id: string, args: object) => ({
			name: "local_glob",
			call_id,
			arguments: { pattern: "**/*", ...args },
		});
		fake.requireTools(id, [list("first", {})]);
		const first = JSON.parse((await resultFor("first")).output!) as { files: string[]; next_cursor: string };
		expect(first.files).toHaveLength(100);
		expect(first.next_cursor).toBe(first.files.at(-1));
		fake.requireTools(id, [
			list("next", { cursor: first.next_cursor }),
			list("notes", { path: "notes", cursor: first.next_cursor }),
			list("traversal", { path: "../private" }),
			list("symlink", { path: "outside-link" }),
		]);
		const rest = JSON.parse((await resultFor("next")).output!) as { files: string[]; next_cursor: null };
		expect([...first.files, ...rest.files]).toEqual(expected);
		expect(rest.next_cursor).toBeNull();
		expect(JSON.parse((await resultFor("notes")).output!)).toEqual({
			files: rest.files.slice(0, -1),
			next_cursor: null,
		});
		for (const callId of ["traversal", "symlink"]) {
			expect(await resultFor(callId)).toMatchObject({ success: false, error: expect.any(String) });
			expect(await resultFor(callId)).not.toHaveProperty("output");
		}
		fake.complete(id);
		await stream.close();
	},
	routeTestTimeoutMs,
);

it(
	"托管会话保留 Agent 工具，只回填已登记的本机别名并隔离成员目录",
	async () => {
		const { fake, open, env, headers, services, login, dataDir, fileRoot } = await setup(true);
		const providerTools = [
			{ type: "function", name: "read", description: "Agent 的文件读取", parameters: { type: "object" } },
			{ type: "function", name: "kit_local_read", description: "Agent 的自定义读取", parameters: { type: "object" } },
			{ type: "web_search" },
			{
				type: "mcp",
				server_label: "fixture_mcp",
				connection_origin: "service",
				transport: { type: "http", server_url: "/api/v1/mcps/fixture/mcp" },
				allowed_tools: null,
			},
		];
		fake.setSavedTools(providerTools);
		const identity = await services.memberAuth.resolve(headers.authorization.slice(7));
		const memberId = identity.view.member!.member_id;
		const peer = await login("file-peer");
		const privateRoot = join(dataDir, "member-files");
		const writableRoot = join(privateRoot, "drafts");
		mkdirSync(writableRoot, { recursive: true });
		const privateFile = join(privateRoot, "private.txt");
		writeFileSync(privateFile, "owner-only text");
		writeFileSync(join(fileRoot, "sample.txt"), "shared text");
		const { app } = open(
			loadConfig({
				...env,
				KIT_AGENTS_CHAT_FILE_ROOTS: JSON.stringify({
					pilot: {
						shared: fileRoot,
						member_roots: { [memberId]: { path: privateRoot, writable_roots: [writableRoot] } },
					},
				}),
			}),
		);
		async function createAs(auth: typeof headers, key: string) {
			const response = await app.request("/api/kit/sessions", {
				method: "POST",
				headers: auth,
				body: JSON.stringify({ agent_slug: "pilot", initial_message: { text: "读取文件", client_message_id: key } }),
			});
			expect(response.status).toBe(201);
			const { data } = (await response.json()) as { data: { session_id: string } };
			const stream = await openedStream(await app.request(`${kitPath(data.session_id)}/stream`, { headers: auth }));
			return { id: data.session_id, stream };
		}
		const owner = await createAs(headers, "owner-file");
		const peerProviderTools = [
			...providerTools,
			{ type: "function", name: "local_write", description: "Agent 的写入工具", parameters: { type: "object" } },
		];
		fake.setSavedTools(peerProviderTools);
		const other = await createAs(peer, "peer-file");
		const readOnlyNames = ["local_glob", "local_grep", "local_read"];
		function expectHostedTools(id: string, saved: FixtureTool[], expected: string[]) {
			const session = fake.inspectSession(id);
			expect(session.environment).toEqual({ type: "openai_hosted" });
			const registered = session.agent!.tools;
			expect(registered.slice(0, saved.length)).toEqual(saved);
			expect(registered.slice(saved.length).map(({ name }) => name)).toEqual(expected);
			expect(JSON.parse(session.metadata!.kit_local_tools!)).toEqual(expected);
		}
		expectHostedTools(owner.id, providerTools, [...readOnlyNames, "local_write", "local_edit"]);
		expectHostedTools(other.id, peerProviderTools, readOnlyNames);
		const ownerInstructions = fake.inspectSession(owner.id).agent!.instructions!;
		const peerInstructions = fake.inspectSession(other.id).agent!.instructions!;
		expect(ownerInstructions).toContain(JSON.stringify(privateRoot));
		expect(ownerInstructions).toContain(JSON.stringify(writableRoot));
		expect(ownerInstructions).toContain("local_write");
		expect(ownerInstructions).toContain("local_edit");
		expect(ownerInstructions).not.toContain(JSON.stringify(fileRoot));
		expect(peerInstructions).toContain(JSON.stringify(fileRoot));
		expect(peerInstructions).not.toContain(JSON.stringify(privateRoot));
		expect(peerInstructions).not.toContain(JSON.stringify(writableRoot));
		expect(peerInstructions).not.toContain("local_write");
		expect(peerInstructions).not.toContain("local_edit");
		const readPrivate = { call_id: "read", arguments: { path: privateFile } };
		fake.requireTools(owner.id, [
			{ ...readPrivate, call_id: "provider-read", name: "read" },
			{ ...readPrivate, call_id: "provider-prefixed-read", name: "kit_local_read" },
			readPrivate,
			{ name: "local_glob", call_id: "list", arguments: { pattern: "**/*", path: privateRoot } },
		]);
		fake.requireTools(other.id, [
			readPrivate,
			{ name: "local_write", call_id: "write", arguments: { path: "denied.txt", content: "denied" } },
			{ name: "local_glob", call_id: "list", arguments: { pattern: "**/*" } },
		]);
		await vi.waitFor(() => {
			expect(fake.toolResults(owner.id)).toMatchObject([
				{ call_id: "read", success: true, output: expect.any(String) },
				{ call_id: "list", success: true, output: JSON.stringify({ files: ["private.txt"], next_cursor: null }) },
			]);
			expect(JSON.parse(fake.toolResults(owner.id)[0]!.output!)).toMatchObject({ content: "owner-only text" });
			const otherResults = fake.toolResults(other.id);
			expect(otherResults).toMatchObject([
				{ call_id: "read", success: false, error: expect.any(String) },
				{ call_id: "list", success: true, output: JSON.stringify({ files: ["sample.txt"], next_cursor: null }) },
			]);
			expect(otherResults[0]).not.toHaveProperty("output");
		});
		expect(existsSync(join(fileRoot, "denied.txt"))).toBe(false);

		delete fake.inspectSession(owner.id).metadata?.kit_local_tools;
		fake.requireTools(owner.id, [
			{ ...readPrivate, name: "read", call_id: "provider-read-without-marker" },
			{ ...readPrivate, call_id: "alias-without-marker" },
		]);
		fake.startAnswer(owner.id);
		await owner.stream.until((frame) => frame?.event === "event" && frame.data.includes("新回答"));
		expect(fake.toolResults(owner.id).map(({ call_id }) => call_id)).toEqual(["read", "list"]);
		fake.complete(owner.id);
		fake.complete(other.id);
		await Promise.all([owner.stream.close(), other.stream.close()]);
	},
	routeTestTimeoutMs,
);

it(
	"本地写入回填不明时重建服务仍去重，并在每次调用复核当前授权",
	async () => {
		const { fake, open, env, headers, services, fileRoot } = await setup(true);
		const memberId = (await services.memberAuth.resolve(headers.authorization.slice(7))).view.member!.member_id;
		const config = (root: string | { path: string; writable_roots: string[] }) =>
			loadConfig({
				...env,
				KIT_AGENTS_CHAT_FILE_ROOTS: JSON.stringify({ pilot: { member_roots: { [memberId]: root } } }),
			});
		const enabled = config({ path: fileRoot, writable_roots: [fileRoot] });
		const server = open(enabled);
		const created = await server.app.request("/api/kit/sessions", {
			method: "POST",
			headers,
			body: JSON.stringify({ agent_slug: "pilot", initial_message: { text: "写文件", client_message_id: "first" } }),
		});
		expect(created.status).toBe(201);
		const { data } = (await created.json()) as { data: { session_id: string } };
		const id = data.session_id;
		const streamUrl = `${kitPath(id)}/stream`;
		const write = {
			name: "local_write",
			call_id: "write",
			arguments: { path: "result.txt", content: "fixture text" },
		};
		const target = join(fileRoot, "result.txt");
		const initial = await openedStream(await server.app.request(streamUrl, { headers }));
		fake.failNextToolResultResponse();
		fake.requireTools(id, [write]);
		await initial.until((frame) => frame?.event === "error");
		await initial.close();
		expect(readFileSync(target, "utf8")).toBe("fixture text");
		unlinkSync(target);

		const restarted = await openedStream(await open(enabled).app.request(streamUrl, { headers }));
		fake.requireTools(id, [write, { name: "local_glob", call_id: "checkpoint", arguments: { pattern: "**/*" } }]);
		await vi.waitFor(() => expect(fake.toolResults(id).map(({ call_id }) => call_id)).toEqual(["write", "checkpoint"]));
		expect(existsSync(target)).toBe(false);
		fake.complete(id);
		await restarted.close();

		const revoked = await openedStream(await open(config(fileRoot)).app.request(streamUrl, { headers }));
		fake.requireTools(id, [{ ...write, call_id: "revoked" }]);
		await vi.waitFor(() =>
			expect(fake.toolResults(id).at(-1)).toMatchObject({
				call_id: "revoked",
				success: false,
				error: expect.stringContaining("[permission_denied]"),
			}),
		);
		expect(existsSync(target)).toBe(false);
		await revoked.close();
	},
	routeTestTimeoutMs,
);

it("保存的 Agent 已占用 Kit 别名时拒绝创建会话并允许修正后重试", async () => {
	const { request, create, fake } = await setup(true);
	fake.setSavedTools([
		{
			type: "function",
			name: "local_read",
			description: "已保存的同名工具",
			parameters: { type: "object" },
		},
	]);
	const response = await request("/api/kit/sessions", "POST", {
		agent_slug: "pilot",
		initial_message: { text: "首轮文本", client_message_id: "alias-collision" },
	});
	expect(response.status).toBe(502);
	expect(await response.json()).toMatchObject({ error: { message: "Agent 已配置同名工具 local_read" } });
	expect(fake.writes("POST", "/agents/sessions")).toHaveLength(0);

	fake.setSavedTools([]);
	await create("alias-collision");
	expect(fake.writes("POST", "/agents/sessions")).toHaveLength(1);
});

it(
	"按持久来源隔离用户对话，关闭试点后保留 Beta 访问与删除确认",
	async () => {
		const { request, create, config, fake, app, login, services } = await setup();
		config.agentsChat!.enabled = false;
		const old = await create();
		expect(fake.legacyCalls()).toBe(1);
		await services.catalog.updateBySlug("pilot", {
			agent_version: 2,
			remote_environment_id: "env_native",
			files: [{ file_id: "file_native" }],
		});
		config.agentsChat!.enabled = true;
		expect(await (await request("/api/kit/agents")).json()).toMatchObject({
			data: [{ slug: "pilot", session_api: "agents" }],
		});
		expect((await request("/api/kit/sessions", "POST", { agent_slug: "pilot" })).status).toBe(400);
		const beta = await create("initial-beta");
		const other = await create("other-beta");
		fake.complete(beta.session_id);
		expect(beta.session_api).toBe("agents");
		expect(old.session_api).toBeUndefined();
		const unsupported = await request("/api/kit/sessions", "POST", {
			agent_slug: "pilot",
			files: [{ file_id: "file" }],
			initial_message: { text: "首轮文本", client_message_id: "unsupported" },
		});
		expect(unsupported.status).toBe(409);
		expect(fake.writes("POST", "/agents/sessions")).toHaveLength(2);
		const path = kitPath(beta.session_id);
		const forbiddenHeaders = await login("other-member");
		expect((await app.request(path, { headers: forbiddenHeaders })).status).toBe(404);
		expect(
			(await request(`${path}/messages`, "POST", { text: "hi", attachments: [{ file_id: "fake-file" }] })).status,
		).toBe(409);
		expect((await request(`${path}/tool-approvals`)).status).toBe(409);
		expect((await request(`${path}/plan`, "POST", { action: "archive" })).status).toBe(409);
		expect(await (await request(`${path}/artifacts`)).json()).toEqual({ data: [] });
		expect(await (await request(`${path}/threads`)).json()).toEqual({ data: [], next_page_token: null });
		config.agentsChat!.enabled = false;
		expect(await (await request(path)).json()).toMatchObject({
			data: { session_api: "agents", usage: { input_tokens: 10 } },
		});
		expect(fake.legacyCalls()).toBe(1);
		expect((await request(kitPath(old.session_id))).status).toBe(200);
		expect(fake.legacyCalls()).toBe(2);
		const { data: plan } = (await (await request(`${path}/plan`, "POST", { action: "delete" })).json()) as {
			data: PlanResponse;
		};
		const confirmation = { plan_id: plan.plan_id, confirm_token: plan.confirm_token };
		expect((await request(kitPath(other.session_id), "DELETE", confirmation)).status).toBe(428);
		expect((await request(kitPath(old.session_id), "DELETE", confirmation)).status).toBe(428);
		expect(fake.writes("DELETE", `/agents/sessions/${beta.session_id}`)).toHaveLength(0);
		expect((await request(path, "DELETE", confirmation)).status).toBe(200);
		expect(fake.writes("DELETE", `/agents/sessions/${beta.session_id}`)).toHaveLength(1);
		expect((await request(path)).status).toBe(404);
	},
	routeTestTimeoutMs,
);

it(
	"首轮回执丢失后按请求标记找回会话，历史回显稳定且 Token 只计一次",
	async () => {
		const { request, open, config, fake, headers, services } = await setup();
		const me = await services.memberAuth.resolve(headers.authorization.slice(7));
		await services.usageLimits.setMember(
			me.view.member!.member_id,
			{ monthly_tokens: 15, daily_tokens: null, daily_active_seconds: null, monthly_active_seconds: null },
			"fixture",
		);
		const payload = {
			agent_slug: "pilot",
			title: "首轮标题",
			initial_message: { text: "首轮输入", client_message_id: "initial-id" },
		};
		fake.failNextStartResponse();
		const lost = await request("/api/kit/sessions", "POST", payload);
		expect(lost.status).toBe(409);
		expect(await lost.json()).toMatchObject({ error: { code: "request_pending", retryable: true } });
		const restarted = open().app;
		const retry = (body = payload) =>
			restarted.request("/api/kit/sessions", { method: "POST", headers, body: JSON.stringify(body) });
		expect((await retry()).status).toBe(409);
		expect((await retry({ ...payload, title: "另一标题" })).status).toBe(409);
		expect(
			(await retry({ ...payload, initial_message: { ...payload.initial_message, client_message_id: "other" } })).status,
		).toBe(409);
		config.agentsChat!.enabled = false;
		fake.showStarts();
		const recovered = await retry();
		expect(recovered.status).toBe(201);
		const { data: session } = (await recovered.json()) as { data: { session_id: string } };
		expect(session).toMatchObject({ session_api: "agents", title: payload.title, status: "running" });
		const id = session.session_id;
		fake.complete(id);
		fake.delayFirstReply();
		const events = await request(`${kitPath(id)}/events`);
		expect(await events.json()).toMatchObject({
			data: [
				{
					event_id: "user_turn_1",
					content: [{ type: "text", text: payload.initial_message.text }],
					metadata: { client_message_id: "initial-id" },
				},
				{ event_id: "answer_turn_1" },
				{ event_id: "turn_1", metadata: { status: "idle" } },
			],
		});
		expect(await (await request("/api/kit/usage-limits")).json()).toMatchObject({ data: { tokens: { used: 16 } } });
		config.agentsChat!.enabled = true;
		const second = await retry({
			...payload,
			initial_message: { ...payload.initial_message, client_message_id: "new" },
		});
		expect(second.status).toBe(403);
		expect(await (await retry()).json()).toMatchObject({ data: { session_id: id } });
		expect(fake.writes("POST", "/agents/sessions")).toHaveLength(1);
		expect(fake.writes("POST", `/agents/sessions/${id}/events`)).toHaveLength(0);
		expect(fake.legacyCalls()).toBe(0);
	},
	routeTestTimeoutMs,
);

it(
	"回显连接 202 回执，跨页历史和断流恢复复用 Item 身份，停止以真实终态为准",
	async () => {
		const { request, seed, fake, services, headers } = await setup();
		const me = await services.memberAuth.resolve(headers.authorization.slice(7));
		await services.usageLimits.setMember(
			me.view.member!.member_id,
			{
				monthly_tokens: 100,
				monthly_active_seconds: null,
				daily_tokens: 30,
				daily_active_seconds: null,
			},
			"fixture",
		);
		const id = await seed();
		const path = kitPath(id);
		fake.deferReady();
		const opening = openedStream(await request(`${path}/stream`));
		void opening.catch(() => undefined);
		await fake.waitForSubscriber(id);
		const early = await Promise.race([
			opening.then(() => true),
			new Promise((resolve) => setTimeout(resolve, 25, false)),
		]);
		expect(early).toBe(false);
		fake.connect(id);
		const stream = await opening;
		const send = (key: string) => request(`${path}/messages`, "POST", { text: "重复文本", client_message_id: key });
		expect(await (await send("first")).json()).toMatchObject({ data: { event_ids: [] } });
		const user = await stream.until((frame) => frame?.event === "event" && JSON.parse(frame.data).role === "user");
		expect(JSON.parse(user.data)).toMatchObject({ event_id: "user_turn_1", metadata: { client_message_id: "first" } });
		expect((await send("first")).status).toBe(202);
		expect((await send("too-early")).status).toBe(409);
		expect(fake.writes("POST", `/agents/sessions/${id}/events`)).toHaveLength(1);
		fake.startAnswer(id);
		const partial = await stream.until(
			(frame) => frame?.event === "event" && JSON.parse(frame.data).content?.[0]?.text === "新",
		);
		expect(JSON.parse(partial.data)).toMatchObject({
			event_id: "answer_turn_1",
			metadata: { event_status: "in_progress" },
		});
		fake.closeStream(id);
		const disconnected = await stream.until((frame) => frame?.event === "error");
		expect(JSON.parse(disconnected.data)).toMatchObject({ retryable: true });
		await stream.close();
		fake.complete(id);
		const resumed = await openedStream(await request(`${path}/stream?after=${encodeURIComponent(partial.id!)}`));
		const history: SessionEvent[] = [];
		let cursor: string | null = null;
		do {
			const body = (await (await request(`${path}/events?limit=1${cursor ? `&page_token=${cursor}` : ""}`)).json()) as {
				data: SessionEvent[];
				next_page_token: string | null;
			};
			history.push(...body.data);
			cursor = body.next_page_token;
		} while (cursor);
		expect(history.map((entry) => entry.event_id)).toEqual(["user_turn_1", "answer_turn_1", "turn_1"]);
		expect(history[0]?.metadata?.client_message_id).toBe("first");
		expect(history[1]?.content).toEqual([{ type: "text", text: "新回答" }]);
		expect((await send("second")).status).toBe(202);
		const second = await resumed.until(
			(frame) => frame?.event === "event" && JSON.parse(frame.data).event_id === "user_turn_2",
		);
		expect(JSON.parse(second.data).metadata.client_message_id).toBe("second");
		expect((await request(`${path}/interrupt`, "POST")).status).toBe(200);
		await resumed.until(
			(frame) => frame?.event === "event" && JSON.parse(frame.data).metadata?.stop_reason?.type === "interrupted",
		);
		expect(await (await request("/api/kit/usage-limits")).json()).toMatchObject({ data: { tokens: { used: 32 } } });
		expect((await send("daily-limit")).status).toBe(403);
		expect(fake.writes("POST", `/agents/sessions/${id}/events`)).toHaveLength(3);
		await resumed.close();
		expect(fake.legacyCalls()).toBe(0);
	},
	routeTestTimeoutMs,
);

it(
	"重启后只读确认未知发送；删除未知时保持保护，需新的显式确认",
	async () => {
		const { request, open, fake, seed, headers } = await setup();
		const id = await seed();
		const path = kitPath(id);
		fake.failNextSendResponse();
		expect(
			(await request(`${path}/messages`, "POST", { text: "可能已受理", client_message_id: "uncertain" })).status,
		).toBe(409);
		fake.complete(id);
		const restarted = open().app;
		const next = (route: string, method = "GET", body?: object) =>
			restarted.request(route, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
		expect(await (await next(`${path}/events`)).json()).toMatchObject({
			data: [
				expect.objectContaining({
					event_id: "user_turn_1",
					metadata: expect.objectContaining({ client_message_id: "uncertain" }),
				}),
				expect.anything(),
				expect.anything(),
			],
		});
		expect(fake.writes("POST", `/agents/sessions/${id}/events`)).toHaveLength(1);
		const confirm = async () => {
			const { data } = (await (await next(`${path}/plan`, "POST", { action: "delete" })).json()) as {
				data: PlanResponse;
			};
			return { plan_id: data.plan_id, confirm_token: data.confirm_token };
		};
		fake.failNextDeleteResponse();
		expect((await next(path, "DELETE", await confirm())).status).toBe(409);
		expect((await next(`${path}/messages`, "POST", { text: "禁止在等待删除时发送" })).status).toBe(409);
		expect(fake.writes("DELETE", `/agents/sessions/${id}`)).toHaveLength(1);
		expect((await next(path, "DELETE", await confirm())).status).toBe(200);
		expect(fake.writes("DELETE", `/agents/sessions/${id}`)).toHaveLength(2);
	},
	routeTestTimeoutMs,
);

it(
	"当前 Session 空闲且最后一轮失败时可确认停止并封存用量",
	async () => {
		const { request, seed, fake } = await setup();
		const id = await seed();
		const path = kitPath(id);
		expect(
			(await request(`${path}/messages`, "POST", { text: "失败的回合", client_message_id: "failed" })).status,
		).toBe(202);
		fake.complete(id, "failed");
		const { data: plan } = (await (await request(`${path}/plan`, "POST", { action: "delete" })).json()) as {
			data: PlanResponse;
		};
		expect((await request(path, "DELETE", { plan_id: plan.plan_id, confirm_token: plan.confirm_token })).status).toBe(
			200,
		);
		expect(fake.writes("POST", `/agents/sessions/${id}/events`)).toHaveLength(1);
		expect(fake.writes("DELETE", `/agents/sessions/${id}`)).toHaveLength(1);
		expect(await (await request("/api/kit/usage-limits")).json()).toMatchObject({ data: { tokens: { used: 16 } } });
	},
	routeTestTimeoutMs,
);

it.each(["completed", "failed", "cancelled"] as const)(
	"历史重建与实时终态 %s 交叉时以同一 Turn 和 Item 的终态为准",
	(status) => {
		const pending = toAgentsTurnEvent({ id: "turn_race", status: "in_progress" });
		const ended = toAgentsTurnEvent({ id: "turn_race", status });
		const item = { id: "item_race", turn_id: "turn_race", type: "message", role: "assistant" as const };
		const partial = toAgentsItemEvent({ ...item, status: "in_progress" })!;
		const done = toAgentsItemEvent({ ...item, status: status === "cancelled" ? "incomplete" : status })!;
		expect(
			reconcileSnapshotHistory([partial, pending], [{ event: done }, { event: ended }]).map((frame) => frame.event),
		).toEqual([partial, pending, done, ended]);
		expect(
			reconcileSnapshotHistory([done, ended], [{ event: partial }, { event: pending }]).map((frame) => frame.event),
		).toEqual([done, ended]);
	},
);

it(
	"已核实取消的 Beta 会话可以确认删除，缺失的最终 Token 保持未知",
	async () => {
		const { create, fake, request } = await setup();
		const { session_id: id } = await create("canceled-start");
		fake.complete(id, "cancelled");
		fake.omitUsage(id);
		const path = kitPath(id);
		const { data: plan } = (await (await request(`${path}/plan`, "POST", { action: "delete" })).json()) as {
			data: PlanResponse;
		};
		expect((await request(path, "DELETE", { plan_id: plan.plan_id, confirm_token: plan.confirm_token })).status).toBe(
			200,
		);
		expect(fake.writes("DELETE", `/agents/sessions/${id}`)).toHaveLength(1);
		expect(await (await request("/api/kit/usage-limits")).json()).toMatchObject({
			data: { tokens: { used: null, status: "unavailable" } },
		});
	},
	routeTestTimeoutMs,
);
