import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { kitPath, openedStream, routeTestTimeoutMs, setup } from "./fixtures/agents-chat.ts";

const directoryQuestion = "目录下有哪些文件";

it("成员没有本机工具时继承上游 Agent 指令", async () => {
	const { create, fake } = await setup();
	fake.setSavedInstructions("Use the agent's original instructions.");
	const { session_id: id } = await create("no-local-workspace");
	expect(fake.inspectSession(id).agent?.instructions).toBeUndefined();
	expect(fake.writes("POST", "/agents/sessions")).toHaveLength(1);
});

it("有本机授权但未选择工作区时，让 Agent 先确认文件所在环境", async () => {
	const { request, fake } = await setup(true);
	const response = await request("/api/kit/sessions", "POST", {
		agent_slug: "pilot",
		initial_message: { client_message_id: "ambiguous-directory", text: directoryQuestion },
	});
	expect(response.status).toBe(201);
	expect(fake.writes("POST", "/agents/sessions")).toMatchObject([
		{ body: { input: directoryQuestion, agent: { instructions: expect.stringContaining("先询问用户") } } },
	]);
});

it(
	"restores the selected file after a lost first-turn receipt and scopes the first tool call",
	async () => {
		const { request, open, headers, fake, fileRoot } = await setup(true);
		const original = "  保留原指令。\n第二行也要保留。  ";
		fake.setSavedInstructions(original);
		writeFileSync(join(fileRoot, "chosen.txt"), "chosen workspace text");
		writeFileSync(join(fileRoot, "other.txt"), "other text");
		const body = {
			agent_slug: "pilot",
			initial_message: { client_message_id: "workspace-first-turn", text: "读取我选择的文件" },
			local_workspace: { kind: "file", path: "chosen.txt" },
		};
		fake.failNextStartResponse();
		expect((await request("/api/kit/sessions", "POST", body)).status).toBe(409);
		const restarted = open().app;
		const create = (payload: typeof body) =>
			restarted.request("/api/kit/sessions", { method: "POST", headers, body: JSON.stringify(payload) });
		fake.showStarts();
		expect((await create({ ...body, local_workspace: { kind: "file", path: "other.txt" } })).status).toBe(409);
		const recovered = await create(body);
		expect(recovered.status).toBe(201);
		const {
			data: { session_id: id },
		} = (await recovered.json()) as { data: { session_id: string } };
		const instructions = fake.inspectSession(id).agent!.instructions!;
		expect(fake.writes("POST", "/agents/sessions")).toMatchObject([
			{ body: { input: body.initial_message.text, agent: { instructions } } },
		]);
		expect(fake.writes("POST", `/agents/sessions/${id}/events`)).toHaveLength(0);
		expect(instructions.startsWith(original)).toBe(true);
		expect(instructions).toContain(JSON.stringify(join(fileRoot, "chosen.txt")));
		expect(instructions).toContain("local_read");
		expect(instructions).toContain('"."');
		expect(instructions).not.toContain("other.txt");
		fake.requireTools(id, [{ name: "local_read", call_id: "chosen", arguments: { path: "." } }]);
		const stream = await openedStream(await restarted.request(`${kitPath(id)}/stream`, { headers }));
		try {
			await vi.waitFor(() => {
				const result = fake.toolResults(id).find((item) => item.call_id === "chosen");
				expect(result).toMatchObject({ success: true });
				expect(JSON.parse(result!.output!).content).toBe("chosen workspace text");
			});
		} finally {
			await stream.close();
		}
	},
	routeTestTimeoutMs,
);

it(
	"询问目录下有哪些文件时，首轮指令指向所选本机目录，列举结果不含相邻文件",
	async () => {
		const { request, fake, fileRoot } = await setup(true);
		mkdirSync(join(fileRoot, "docs"));
		writeFileSync(join(fileRoot, "docs", "notes.txt"), "notes");
		writeFileSync(join(fileRoot, "sibling.txt"), "private sibling");
		const created = await request("/api/kit/sessions", "POST", {
			agent_slug: "pilot",
			initial_message: { text: directoryQuestion, client_message_id: "workspace-dir" },
			local_workspace: { kind: "directory", path: "docs" },
		});
		expect(created.status).toBe(201);
		const {
			data: { session_id: id },
		} = (await created.json()) as { data: { session_id: string } };
		const instructions = fake.inspectSession(id).agent!.instructions!;
		expect(fake.writes("POST", "/agents/sessions")).toMatchObject([
			{ body: { input: directoryQuestion, agent: { instructions } } },
		]);
		expect(instructions).toContain("已明确指定本机读取范围");
		expect(instructions).toContain("直接使用本机只读工具查看当前选择");
		expect(instructions).toContain("明确指定远端或沙箱文件时，使用沙箱工具");
		expect(instructions).toContain(JSON.stringify(join(fileRoot, "docs")));
		expect(instructions).toContain("local_glob");
		expect(instructions).toContain("local_grep");
		expect(instructions).not.toContain("sibling.txt");
		fake.requireTools(id, [{ name: "local_glob", call_id: "listing", arguments: { pattern: "**/*" } }]);
		const stream = await openedStream(await request(`${kitPath(id)}/stream`));
		try {
			await vi.waitFor(() => {
				const result = fake.toolResults(id).find((item) => item.call_id === "listing");
				expect(result).toMatchObject({ success: true });
				expect(JSON.parse(result!.output!).files).toEqual(["notes.txt"]);
			});
		} finally {
			await stream.close();
		}
	},
	routeTestTimeoutMs,
);
