import { expect, it, vi } from "vitest";
import { createKitClient } from "../providers/kit/client.ts";
import { type ComposerBinding, createComposer } from "./composer.ts";

it("retries an Agents start with the same message ID and sends later messages through the chat", async () => {
	const requests: unknown[] = [];
	const client = createKitClient({
		baseUrl: "https://kit.test",
		fetchImpl: async (input, init) => {
			expect(new URL(String(input)).pathname).toBe("/api/kit/sessions");
			requests.push(JSON.parse(String(init?.body)));
			return requests.length === 1
				? Response.json({ error: { code: "request_pending", message: "未确认" } }, { status: 409 })
				: Response.json({ data: { session_id: "created", session_api: "agents" } }, { status: 201 });
		},
	});
	const composer = createComposer(client);
	const send = vi.fn(async () => undefined);
	const onSessionCreated = vi.fn();
	const binding: ComposerBinding = {
		agentSlug: "agent",
		sessionId: null,
		sessionApi: "agents",
		files: [],
		send,
		onSessionCreated,
	};
	composer.setTarget("agent", null);
	await expect(composer.send("同样的文本", binding)).rejects.toMatchObject({ code: "request_pending" });
	await composer.send("同样的文本", { ...binding, sessionApi: undefined });
	expect(requests).toEqual([
		{
			agent_slug: "agent",
			title: "同样的文本",
			initial_message: { text: "同样的文本", client_message_id: expect.any(String) },
		},
		requests[0],
	]);
	expect(onSessionCreated).toHaveBeenCalledExactlyOnceWith("created");
	expect(send).not.toHaveBeenCalled();
	composer.setTarget("agent", "created");
	await composer.send("同样的文本", { ...binding, sessionId: "created" });
	expect(send).toHaveBeenCalledExactlyOnceWith("同样的文本", {
		sessionId: "created",
		attachments: [],
		skills: undefined,
	});
});

it("binds a draft workspace to session creation and scopes Agents retries to that selection", async () => {
	const requests: Array<{ local_workspace: unknown; initial_message: { text: string; client_message_id: string } }> =
		[];
	const client = createKitClient({
		baseUrl: "https://kit.test",
		fetchImpl: async (_url, init) => {
			requests.push(JSON.parse(String(init?.body)));
			return Response.json({ error: { code: "request_pending", message: "pending" } }, { status: 409 });
		},
	});
	const composer = createComposer(client);
	const binding: ComposerBinding = {
		agentSlug: "pilot",
		sessionId: null,
		sessionApi: "agents",
		files: [],
		send: vi.fn(),
		localWorkspace: { kind: "directory", path: "docs" },
	};
	for (const path of ["docs", "docs", "src"]) {
		await expect(
			composer.send("检查文件", { ...binding, localWorkspace: { kind: "directory", path } }),
		).rejects.toMatchObject({ code: "request_pending" });
	}
	expect(requests[0]?.local_workspace).toEqual({ kind: "directory", path: "docs" });
	expect(requests[0]?.initial_message.text).toBe("检查文件");
	expect(requests[1]).toEqual(requests[0]);
	expect(requests[2]?.local_workspace).toEqual({ kind: "directory", path: "src" });
	expect(requests[2]?.initial_message.client_message_id).not.toBe(requests[0]?.initial_message.client_message_id);
});
