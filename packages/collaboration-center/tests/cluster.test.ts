import { randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "vitest";
import { WebSocket } from "ws";
import { createAgentsApi, createCollaborationCenter } from "../src/index.js";
import { createPool, type Session } from "../src/store.js";
import { createToolBridge } from "../src/tool-bridge.js";

type Message = Record<string, unknown>;
type FixtureData = { id: string; code: string; token: string; deviceId: string; remoteId: string; data: Message[] };
const db = process.env.COLLAB_TEST_DATABASE_URL;

test.skipIf(!db)(
	"headless pairing, group isolation, tool callback, node failover and standalone continuation",
	async () => {
		if (!db) return;
		const sockets: WebSocket[] = [];
		const database = createPool(db);
		const centers: Awaited<ReturnType<typeof createCollaborationCenter>>[] = [];
		const streams = new Set<ServerResponse>();
		let mcpToken: string | undefined;
		const remote = { id: "sesn_" + randomUUID(), status: "idle", stop_reason: null };
		const items: Message[] = [];
		let writes = 0;
		let creates = 0;
		function publish(text: string) {
			const id = "msg_" + randomUUID();
			const completed = {
				object: "message",
				status: "completed",
				id,
				type: "message",
				role: "assistant",
				content: [{ type: "text", text }],
			};
			items.push(completed);
			for (const stream of streams) {
				const start = { type: "event_start", event: { id, type: "message" }, object: "message", status: "in_progress" };
				const delta = {
					type: "event_delta",
					event_id: id,
					delta: { type: "content_delta", index: 0, content: { type: "text", text } },
					object: "content",
					status: "in_progress",
				};
				for (const event of [start, delta, completed]) stream.write(`data: ${JSON.stringify(event)}\n\n`);
			}
		}
		async function post(req: AsyncIterable<Buffer>, path: string, reply: (code: number, data: unknown) => void) {
			const parts: Buffer[] = [];
			for await (const part of req) parts.push(part);
			const body = JSON.parse(Buffer.concat(parts).toString());
			if (path === "/api/v1/agentstudio/sessions") {
				expect(body.agent).toEqual({ type: "agent", id: "agent_fixture" });
				expect(body.environment_id).toBe("env_fixture");
				expect(body).not.toHaveProperty("input");
				expect(body.mcp_configs[0].mcp_server_name).toBe("mcp-fixture");
				mcpToken = body.mcp_configs[0].headers["X-Collab-Session"];
				creates++;
				return reply(201, remote);
			}
			expect(path).toBe(`/api/v1/agentstudio/sessions/${remote.id}/events`);
			expect(streams.size).toBeGreaterThan(0);
			const event = body.input[0];
			expect(Object.keys(body)).toEqual(["input"]);
			expect(event.role).toBe("user");
			writes++;
			if (event.type === "interrupt") return reply(200, { data: [] });
			expect(event.type).toBe("message");
			const [text] = event.content;
			expect(text.type).toBe("text");
			if (text.text === "uncertain") return reply(502, {});
			if (writes > 1) publish(text.text);
			reply(200, { data: [{ id: "msg_user", ...event }] });
		}
		const upstream = createServer(async (req, res) => {
			const url = new URL(req.url ?? "/", "http://localhost");
			const path = url.pathname;
			const reply = (code: number, data: unknown) => {
				res.statusCode = code;
				res.setHeader("content-type", "application/json");
				res.end(JSON.stringify(data));
			};
			expect(req.headers["openai-beta"]).toBeUndefined();
			if (req.method === "POST") return post(req, path, reply);
			if (path.endsWith("/events/stream")) {
				expect(url.searchParams.get("event_deltas[]")).toBe("message");
				res.writeHead(200, { "Content-Type": "text/event-stream" });
				res.write(": connected\n\n");
				streams.add(res);
				res.on("close", () => streams.delete(res));
			} else if (path.endsWith("/events")) reply(200, { data: items, next_page: null });
			else reply(200, remote);
		});
		await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
		const agents = createAgentsApi({
			baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/api/v1/agentstudio`,
			apiKey: "mock",
			agentId: "agent_fixture",
			environmentId: "env_fixture",
			mcpServerName: "mcp-fixture",
		});
		const prefix = randomUUID();
		const alice = `${prefix}:alice`;
		const bob = `${prefix}:bob`;
		const add = async () => {
			const center = await createCollaborationCenter({
				databaseUrl: db,
				agents,
				pollIntervalMs: 100,
				mcpSessionSecret: "fixture-secret-shared-by-both-nodes-long",
				authenticateUser: async (token) => (token === alice || token === bob ? token : null),
			});
			centers.push(center);
			const server = center.listen({ port: 0, hostname: "127.0.0.1" });
			await new Promise<void>((resolve) => server.once("listening", resolve));
			return { center, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
		};
		async function request<T = FixtureData>(
			base: string,
			path: string,
			token?: string,
			body?: object,
			method = body ? "POST" : "GET",
			code = 200,
		) {
			const headers = new Headers();
			if (token) headers.set("Authorization", `Bearer ${token}`);
			if (body) headers.set("Content-Type", "application/json");
			const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
			const result = res.status === 204 ? {} : ((await res.json()) as { data?: T });
			expect(res.status, JSON.stringify(result)).toBe(code);
			return result.data as T;
		}
		async function pair(base: string, groupId: string, owner: string, scopes: string[]) {
			const invite = await request(base, `/v1/admin/groups/${groupId}/invites`, owner, { scopes }, "POST", 201);
			const pairBody = { label: scopes[0], code: invite.code };
			const device = await request(base, "/v1/pair", undefined, pairBody, "POST", 201);
			await request(base, "/v1/pair", undefined, pairBody, "POST", 404);
			return device;
		}
		async function socket(base: string, token: string) {
			const ws = new WebSocket(base.replace("http:", "ws:") + "/v1/runtime");
			sockets.push(ws);
			const received: Message[] = [];
			ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
			await new Promise<void>((resolve, reject) => ws.once("open", resolve).once("error", reject));
			const write = (data: object) => ws.send(JSON.stringify(data));
			async function next(type: string) {
				for (let attempt = 0; attempt < 140; attempt++) {
					const index = received.findIndex((item) => item.type === type || item.type === "error");
					if (index >= 0) {
						const item = received.splice(index, 1)[0];
						expect(item?.type, JSON.stringify(item)).toBe(type);
						return item;
					}
					await delay(50);
				}
				throw new Error(`Timed out waiting for ${type}: ${JSON.stringify(received)}`);
			}
			write({ type: "authenticate", token });
			await next("ready");
			return { ws, write, next, received };
		}
		try {
			const [a, b] = await Promise.all([add(), add()]);
			const group = await request(a.url, "/v1/admin/groups", alice, { name: "Office" }, "POST", 201);
			const other = await request(a.url, "/v1/admin/groups", bob, { name: "Other" }, "POST", 201);
			await request(b.url, `/v1/admin/groups/${group.id}/devices`, bob, undefined, "GET", 404);
			const browser = await pair(a.url, group.id, alice, ["chat"]);
			const dsh = await pair(b.url, group.id, alice, ["tools", "chat"]);
			const outsider = await pair(a.url, other.id, bob, ["chat"]);
			const c1 = await socket(a.url, browser.token);
			let c2 = await socket(b.url, dsh.token);
			c2.write({
				type: "tools.replace",
				tools: [
					{
						name: "read_value",
						description: "Read value",
						approval: true,
						parameters: { type: "object", properties: { x: { type: "integer" } }, required: ["x"] },
					},
				],
			});
			await c2.next("tools.registered");
			const session = await request(a.url, "/v1/sessions", browser.token, {}, "POST", 201);
			const path = `/v1/sessions/${session.id}`;
			await request(a.url, path, outsider.token, undefined, "GET", 404);
			for (const client of [c1, c2]) {
				client.write({ type: "session.subscribe", sessionId: session.id });
				await client.next("session.changed");
			}
			const first = { commandId: randomUUID(), text: `${dsh.deviceId}/read_value` };
			await request(a.url, path + "/messages", browser.token, first, "POST", 202);
			expect(mcpToken).toBeTruthy();
			const callMcp = (name: string, args: object, token?: string) =>
				fetch(a.url + "/v1/mcp", {
					method: "POST",
					headers: { "Content-Type": "application/json", ...(token && { "X-Collab-Session": token }) },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
				});
			expect((await callMcp("list_device_tools", {})).status).toBe(403);
			const listing = await callMcp("list_device_tools", {}, mcpToken);
			expect(listing.status).toBe(200);
			const directory = (await listing.json()) as { result: { content: { text: string }[] } };
			expect(JSON.parse(directory.result.content[0]?.text ?? "{}").tools).toMatchObject([{ name: "read_value" }]);
			const mcpResult = callMcp("invoke_device_tool", { toolId: first.text, arguments: { x: 7 } }, mcpToken);
			const invocationPath = `/v1/admin/groups/${group.id}/invocations`;
			let pending: { id: string; status: string }[] = [];
			await expect
				.poll(
					async () => {
						pending = await request<typeof pending>(a.url, invocationPath, alice);
						return pending[0]?.status;
					},
					{ timeout: 8_000 },
				)
				.toBe("waiting_approval");
			expect(c2.received.some((item) => item.type === "tool.invoke")).toBe(false);
			await request(a.url, `${invocationPath}/${pending[0]?.id}/approval`, alice, { allow: true }, "POST", 204);
			const review = await request<{ arguments: Message }>(a.url, `${invocationPath}/${pending[0]?.id}`, alice);
			expect(review.arguments).toEqual({ x: 7 });
			const call = await c2.next("tool.invoke");
			expect(call?.arguments).toEqual({ x: 7 });
			const toolOutput = "value=7: " + "测".repeat(4_000);
			const result = { type: "tool.result", invocationId: call?.invocationId, success: true, output: toolOutput };
			for (let i = 0; i < 2; i++) {
				c2.write(result);
				await c2.next("tool.ack");
			}
			const mcpResponse = await mcpResult;
			expect(mcpResponse.status).toBe(200);
			expect(await mcpResponse.json()).toMatchObject({ result: { isError: false, content: [{ text: toolOutput }] } });
			// Bind only this session before exposing the same device function to MA or Agents API.
			const grantId = randomUUID();
			const secondDraft = await request(a.url, "/v1/sessions", browser.token, {}, "POST", 201);
			const route = createToolBridge(database, undefined, new Set(), true);
			const sessions = await database.query<Session>("SELECT * FROM collaboration_sessions WHERE id=ANY($1::uuid[])", [
				[session.id, secondDraft.id],
			]);
			const sourceSession = sessions.rows.find((row) => row.id === session.id)!;
			const otherSession = sessions.rows.find((row) => row.id === secondDraft.id)!;
			const registerBash = (grant: string, target = session.id) => {
				c2.write({
					type: "tools.replace",
					tools: [
						{
							name: "local_bash",
							description: "Local shell",
							parameters: { type: "object" },
							approval: true,
							connectionBound: true,
							localScopes: [{ sessionId: target, grantId: grant, workspace: "Project A" }],
						},
					],
				});
			};
			const bash = (args: object) =>
				callMcp("invoke_device_tool", { toolId: `${dsh.deviceId}/local_bash`, arguments: args }, mcpToken);
			const complete = async (frame: Message, outcome: Promise<Response>) => {
				c2.write({ type: "tool.result", invocationId: frame.invocationId, success: true, output: "completed" });
				await c2.next("tool.ack");
				expect(await (await outcome).json()).toMatchObject({ result: { isError: false } });
			};
			const outsiderDraft = await request(b.url, "/v1/sessions", outsider.token, {}, "POST", 201);
			registerBash(grantId, outsiderDraft.id);
			expect(await c2.next("error")).toMatchObject({ code: "invalid_session_scope" });
			registerBash(grantId);
			await c2.next("tools.registered");
			const registered = await route.functions(sourceSession);
			expect(registered).toHaveLength(1);
			expect(await route.functions(otherSession)).toEqual([]);
			expect(
				await route.invokeFunction(otherSession, {
					turn_id: "different",
					call_id: "other-session",
					name: registered[0]!.name,
					arguments: { action: "list" },
				}),
			).toMatchObject({ success: false });
			const jobId = randomUUID();
			for (const args of [{ action: "list" }, { action: "logs", job_id: jobId }]) {
				const read = bash(args);
				const frame = await c2.next("tool.invoke");
				expect(frame).toMatchObject({ sessionId: session.id, grantId, approved: false, arguments: args });
				await complete(frame!, read);
			}
			const stopArgs = { action: "stop", job_id: jobId };
			const stop = bash(stopArgs);
			const preview = await c2.next("tool.preview");
			const invocationId = preview!.invocationId;
			const decision = `${invocationPath}/${invocationId}/approval`;
			expect(preview).toMatchObject({ sessionId: session.id, grantId, approved: false, arguments: stopArgs });
			await request(a.url, decision, alice, { allow: true }, "POST", 409);
			c2.write({ type: "tool.preview.result", invocationId, preview: { command: "pnpm dev", cwd: "frontend" } });
			await c2.next("tool.preview.ack");
			expect(await request(b.url, `${invocationPath}/${invocationId}`, alice)).toMatchObject({
				status: "waiting_approval",
				workspace: "Project A",
				device_id: dsh.deviceId,
				arguments: stopArgs,
				preview: { command: "pnpm dev", cwd: "frontend" },
			});
			expect(c2.received.some((frame) => frame.type === "tool.invoke")).toBe(false);
			await request(a.url, decision, bob, { allow: true }, "POST", 404);
			await request(a.url, decision, alice, { allow: true }, "POST", 204);
			await request(a.url, decision, alice, { allow: true }, "POST", 409);
			const stopCall = await c2.next("tool.invoke");
			expect(stopCall).toMatchObject({
				invocationId,
				sessionId: session.id,
				grantId,
				approved: true,
				arguments: stopArgs,
			});
			expect(Date.parse(String(stopCall?.expiresAt))).toBeGreaterThan(Date.now());
			await complete(stopCall!, stop);
			const staleApproval = bash({ command: "pnpm dev", run_in_background: true });
			const pendingBash = async () =>
				(await request<typeof pending>(a.url, invocationPath, alice)).find((row) => row.status === "waiting_approval")
					?.id;
			await expect.poll(pendingBash).toBeTruthy();
			const originalId = await pendingBash();
			registerBash(randomUUID());
			await c2.next("tools.registered");
			expect(await route.functions(sourceSession)).toEqual(registered);
			await request(a.url, `${invocationPath}/${originalId}/approval`, alice, { allow: true }, "POST", 409);
			expect(await (await staleApproval).json()).toMatchObject({ result: { isError: true } });
			expect(c2.received.some((frame) => frame.type === "tool.invoke")).toBe(false);
			const logged = bash({ action: "logs", job_id: jobId });
			const delivered = await c2.next("tool.invoke");
			c2 = await socket(b.url, dsh.token);
			const receiptOnly = await c2.next("tool.invoke");
			expect(receiptOnly).toMatchObject({
				invocationId: delivered?.invocationId,
				grantId: delivered?.grantId,
				replay: true,
				arguments: {},
			});
			await complete(receiptOnly!, logged);
			await route.close();

			const boundTool = {
				type: "tools.replace",
				tools: [
					{
						name: "write_value",
						description: "Write value on the current connection",
						approval: true,
						connectionBound: true,
						parameters: { type: "object", properties: { x: { type: "integer" } }, required: ["x"] },
					},
				],
			};
			c2.write(boundTool);
			await c2.next("tools.registered");
			const invokeBound = () =>
				callMcp("invoke_device_tool", { toolId: `${dsh.deviceId}/write_value`, arguments: { x: 7 } }, mcpToken);
			const pendingBound = async () => {
				const rows = await request<typeof pending>(a.url, invocationPath, alice);
				return rows.find((row) => row.status === "waiting_approval")?.id;
			};
			const stale = invokeBound();
			await expect.poll(pendingBound).toBeTruthy();
			const staleId = await pendingBound();
			const reconnected = await socket(b.url, dsh.token);
			reconnected.write(boundTool);
			await reconnected.next("tools.registered");
			expect(await (await stale).json()).toMatchObject({ result: { isError: true } });
			await request(a.url, `${invocationPath}/${staleId}/approval`, alice, { allow: true }, "POST", 409);
			expect(reconnected.received.some((frame) => frame.type === "tool.invoke")).toBe(false);

			const boundResult = invokeBound();
			await expect.poll(pendingBound).toBeTruthy();
			const boundId = await pendingBound();
			await request(a.url, `${invocationPath}/${boundId}/approval`, alice, { allow: true }, "POST", 204);
			await reconnected.next("tool.invoke");
			const replay = await socket(b.url, dsh.token);
			replay.write(boundTool);
			await replay.next("tools.registered");
			expect(await replay.next("tool.invoke")).toMatchObject({ invocationId: boundId, replay: true });
			replay.write({ type: "tool.result", invocationId: boundId, success: true, output: "saved" });
			await replay.next("tool.ack");
			expect(await (await boundResult).json()).toMatchObject({
				result: { isError: false, content: [{ text: "saved" }] },
			});
			publish("value=7");
			const history = (await request(a.url, path + "/items", browser.token)).data;
			expect(history).toMatchObject([{ type: "message", content: [{ text: "value=7" }] }]);
			expect((await request(b.url, path + "/items", dsh.token)).data).toEqual(history);
			const priorBackend = (await request(a.url, path, browser.token)).remoteId;
			async function owner() {
				return (
					await database.query<{ lease_owner: string }>(
						"SELECT lease_owner FROM collaboration_sessions WHERE id=$1 AND stream_ready",
						[session.id],
					)
				).rows[0]?.lease_owner;
			}
			await expect.poll(owner).toBeTruthy();
			const from = (await owner()) === a.center.instanceId ? a : b;
			const remaining = from === a ? b : a;
			await from.center.close();
			const revoked = await socket(remaining.url, dsh.token);
			const closed = new Promise<number>((resolve) => revoked.ws.once("close", resolve));
			await request(
				remaining.url,
				`/v1/admin/groups/${group.id}/devices/${dsh.deviceId}`,
				alice,
				undefined,
				"DELETE",
				204,
			);
			expect(await closed).toBe(1008);
			await request(remaining.url, path, dsh.token, undefined, "GET", 401);
			await expect.poll(owner).toBe(remaining.center.instanceId);
			const c3 = await socket(remaining.url, browser.token);
			c3.write({ type: "session.subscribe", sessionId: session.id });
			await c3.next("session.changed");
			const second = { commandId: randomUUID(), text: "continue in cloud" };
			await request(remaining.url, path + "/messages", browser.token, second, "POST", 202);
			expect(await c3.next("session.delta")).toMatchObject({ event: { type: "event_start" } });
			expect(await c3.next("session.delta")).toMatchObject({
				event: { type: "event_delta", delta: { content: { text: second.text } } },
			});

			await request(remaining.url, path + "/messages", browser.token, second, "POST", 202);
			expect(await request(remaining.url, `${path}/commands/${second.commandId}`, browser.token)).toEqual({
				status: "accepted",
			});
			expect((await request(remaining.url, path, browser.token)).remoteId).toBe(priorBackend);
			expect((await request(remaining.url, path + "/items", browser.token)).data).toHaveLength(2);
			expect({ creates, writes }).toEqual({ creates: 1, writes: 2 });
			const uncertain = { commandId: randomUUID(), text: "uncertain" };
			await request(remaining.url, path + "/messages", browser.token, uncertain, "POST", 502);
			await request(remaining.url, path + "/messages", browser.token, uncertain, "POST", 409);
			expect(writes).toBe(3);
			await request(remaining.url, path + "/cancel", browser.token, { commandId: randomUUID() }, "POST", 202);
			expect(writes).toBe(4);
			const openapi = (await (await fetch(remaining.url + "/v1/openapi.json")).json()) as { paths: Message };
			expect(openapi.paths["/v1/admin/groups"]).toBeTruthy();
			expect(openapi.paths["/v1/admin/groups/{groupId}/invocations/{invocationId}"]).toMatchObject({
				get: {
					responses: {
						"2XX": {
							content: {
								"application/json": {
									schema: {
										properties: {
											data: {
												properties: {
													session_id: {},
													workspace: {},
													arguments: {},
													preview: { properties: { command: {}, cwd: {} } },
												},
											},
										},
									},
								},
							},
						},
					},
				},
			});
		} finally {
			for (const client of sockets) client.terminate();
			await Promise.all(centers.map((center) => center.close()));
			for (const stream of streams) stream.end();
			await new Promise<void>((resolve) => upstream.close(() => resolve()));
			await database.end();
		}
	},
	35_000,
);
