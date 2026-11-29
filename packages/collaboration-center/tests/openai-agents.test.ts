import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "vitest";
import { createOpenAiAgentsApi } from "../src/openai-agents-api.js";

test("Agents API keeps first input, function calls and subsequent events in one session", async () => {
	const url = "/compatible-mode/v1/agents/sessions";
	const session = {
		id: "sess_test",
		status: "requires_action",
		required_actions: [
			{
				type: "function_call",
				name: "android_read_text",
				turn_id: "turn_test",
				call_id: "call_test",
				arguments: { path: "sample.txt" },
			},
		],
		agent: { tools: [{ type: "function", name: "android_read_text" }] },
	};
	const delivered: unknown[] = [];
	const upstream = createServer(async (request, response) => {
		expect(request.headers["openai-beta"]).toBe("agents=v1");
		expect(request.headers.authorization).toBe("Bearer fixture");
		if (request.method === "POST") {
			const chunks = [];
			for await (const chunk of request) chunks.push(chunk);
			delivered.push({
				path: request.url,
				body: JSON.parse(Buffer.concat(chunks).toString()),
				key: request.headers["idempotency-key"],
			});
		}
		if (request.headers.accept === "text/event-stream") {
			response.writeHead(200, { "Content-Type": "text/event-stream" });
			response.end(
				'data: {"type":"agent.session.turn.output_text.delta","item_id":"msg_test","content_index":0,"delta":"OK"}\n\n',
			);
			return;
		}
		const itemsUrl = `${url}/sess_test/items?order=asc&limit=20&after=prev`;
		const data =
			request.url === itemsUrl ? { has_more: true, last_id: "msg_test", data: [{ id: "msg_test" }] } : session;
		response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
	});
	try {
		await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
		const api = createOpenAiAgentsApi({
			baseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/compatible-mode/v1`,
			apiKey: "fixture",
			model: "qwen3.8-max",
		});
		const functions = [
			{ type: "function" as const, name: "android_read_text", description: "Read", parameters: { type: "object" } },
		];
		const input = (text: string) => [{ role: "user", content: [{ type: "input_text", text }] }];
		const created = await api.create(undefined, { text: "read sample.txt", functions });
		const [action] = created.actions ?? [];
		expect(created.functionNames).toEqual(["android_read_text"]);
		expect(action).toEqual(session.required_actions[0]);
		if (!action || !api.submitToolResult) throw new Error("Expected function support");
		const items = await api.items(created.id, new URLSearchParams({ page: "prev", limit: "20" }));
		expect(items).toEqual({ data: [{ id: "msg_test" }], next_page: "msg_test" });
		await api.submitToolResult(created.id, action, { success: true, output: "sample" });
		await api.send(created.id, "continue", "command-2");
		expect(delivered).toEqual([
			{
				path: url,
				body: {
					agent: { model: "qwen3.8-max", tools: functions },
					environment: { type: "none" },
					input: input("read sample.txt"),
				},
				key: undefined,
			},
			{
				path: `${url}/sess_test/events`,
				body: {
					events: [
						{
							type: "agent.session.input.tool_result",
							turn_id: "turn_test",
							call_id: "call_test",
							success: true,
							output: "sample",
						},
					],
				},
				key: expect.stringMatching(/^[a-f0-9]{64}$/),
			},
			{
				path: `${url}/sess_test/events`,
				body: { events: [{ type: "agent.session.input.message", input: input("continue") }] },
				key: "command-2",
			},
		]);
		const stream = [];
		for await (const event of api.watch(created.id, AbortSignal.timeout(1000), async () => {})) stream.push(event);
		expect(stream).toEqual([
			{ type: "event_delta", event_id: "msg_test", delta: { index: 0, content: { type: "text", text: "OK" } } },
		]);
	} finally {
		await new Promise<void>((resolve) => upstream.close(() => resolve()));
	}
});
