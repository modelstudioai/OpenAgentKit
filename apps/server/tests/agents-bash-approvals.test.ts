import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceBashAvailable } from "@openagentkit/collaboration-sdk/node";
import type { ToolApprovalDecision } from "@openagentkit/sdk/protocol";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentsFunctionCall, AgentsFunctionResult } from "../src/gateway/agents-chat.ts";
import { createAgentsBashApprovals } from "../src/services/agents-bash-approvals.ts";
import { createAgentsLocalFileTool } from "../src/services/agents-local-file-tool.ts";
import { type BashDirectory, createLocalWorkspaces } from "../src/services/local-workspaces.ts";
import { createSessionMutations } from "../src/services/session-mutations.ts";

const dirs: string[] = [];
const isolated = it.skipIf(!workspaceBashAvailable());
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const command = process.platform === "win32" ? "[IO.File]::AppendAllText('proof','x')" : "printf x >> proof";
const base: AgentsFunctionCall = {
	type: "function_call",
	name: "local_bash",
	turn_id: "t1",
	call_id: "c1",
	arguments: { command },
};

async function fixture() {
	const root = await realpath(await mkdtemp(join(tmpdir(), "kit-agents-bash-")));
	dirs.push(root);
	const keys = new Set<string>();
	const receipts: AgentsFunctionResult[] = [];
	const state = {
		calls: [base],
		explicitLocalTools: true,
		registered: new Set(["local_bash"]),
		localTools: new Set(["local_bash"]),
	};
	const gateway = {
		readRequiredActions: vi.fn(async () => state),
		postToolResult: vi.fn(async (_session: string, _call: AgentsFunctionCall, result: AgentsFunctionResult) => {
			receipts.push(result);
		}),
	};
	const memberActive = vi.fn(async () => true);
	const resolveDirectory = vi.fn(async (): Promise<BashDirectory | undefined> => ({ root, scopeId: "scope" }));
	const beforeClaim = vi.fn(async () => {});
	const make = () =>
		createAgentsBashApprovals({
			gateway,
			resolveRoot: (_slug, member) => (member === "owner" ? root : undefined),
			resolveDirectory,
			memberActive,
			results: {
				has: async (_session, key) => keys.has(key),
				claim: async (_session, key) => {
					await beforeClaim();
					if (keys.has(key)) return false;
					keys.add(key);
					return true;
				},
			},
			mutations: createSessionMutations(async () => false),
		});
	const api = make();
	const ctx = { sessionId: "s", slug: "catalog", memberId: "owner" };
	const list = () => api.bashApprovals("s", "catalog", "owner");
	const submit = (d: ToolApprovalDecision) => api.respondBash("s", "catalog", "owner", d);
	const poll = () => api.validateBash(ctx, state, new AbortController().signal);
	async function decision(result: "allow" | "deny") {
		const [req] = (await list()).requests;
		expect(req).toMatchObject({ actionable: true, name: "local_bash", arguments: { command, cwd: root } });
		return { batch_id: req!.batch_id, call_id: req!.call_id, result };
	}
	return {
		beforeClaim,
		root,
		api,
		state,
		list,
		submit,
		poll,
		decision,
		make,
		gateway,
		memberActive,
		resolveDirectory,
		keys,
		receipts,
		proof: () => readFile(join(root, "proof"), "utf8"),
	};
}

isolated("只有完整登记可以展示；GET 与通知只验证命令，重复点击只启动并回填一次", async () => {
	const f = await fixture();
	f.state.explicitLocalTools = false;
	await f.poll();
	expect((await f.list()).requests).toEqual([]);
	f.state.explicitLocalTools = true;
	f.state.registered.clear();
	expect((await f.list()).requests).toEqual([]);
	f.state.registered.add("local_bash");
	await f.poll();
	const d = await f.decision("allow");
	await expect(f.proof()).rejects.toMatchObject({ code: "ENOENT" });
	expect(f.keys.size).toBe(0);
	const outcomes = await Promise.allSettled([f.submit(d), f.submit(d)]);
	expect(outcomes.filter((x) => x.status === "fulfilled")).toHaveLength(1);
	expect(await f.proof()).toBe("x");
	expect(f.receipts).toHaveLength(1);
	expect(f.receipts[0]).toMatchObject({ success: true });
	await f.poll();
	await expect(f.submit(d)).rejects.toMatchObject({ code: "conflict" });
	expect(await f.proof()).toBe("x");
});

isolated("命令、会话、成员、重启和撤权不能复用旧的批准；拒绝只提交工具错误", async () => {
	const f = await fixture();
	const d = await f.decision("allow");
	f.state.calls = [{ ...base, arguments: { command: `${command} ` } }];
	await expect(f.submit(d)).rejects.toMatchObject({ code: "conflict" });
	f.state.calls = [base];
	await expect(f.api.respondBash("other", "catalog", "owner", d)).rejects.toMatchObject({ code: "conflict" });
	await expect(f.api.respondBash("s", "catalog", "other", d)).rejects.toMatchObject({ code: "conflict" });
	await expect(f.make().respondBash("s", "catalog", "owner", d)).rejects.toMatchObject({ code: "conflict" });
	f.memberActive.mockResolvedValueOnce(false);
	await expect(f.submit(d)).rejects.toMatchObject({ code: "conflict" });
	expect(f.keys.size).toBe(0);
	await f.submit({ ...d, result: "deny" });
	await expect(f.proof()).rejects.toMatchObject({ code: "ENOENT" });
	expect(f.receipts).toEqual([{ success: false, error: expect.stringContaining("permission_denied") }]);
});

isolated("结果送达未知时跨重启保留占位，其他调用仍可审批；无效命令自动回填错误", async () => {
	const f = await fixture();
	const d = await f.decision("allow");
	f.gateway.postToolResult.mockRejectedValueOnce(new Error("lost"));
	await expect(f.submit(d)).rejects.toMatchObject({ code: "provider_error" });
	const restored = f.make();
	const list = () => restored.bashApprovals("s", "catalog", "owner");
	expect((await list()).requests[0]).toMatchObject({ call_id: "c1", actionable: false, status: "uncertain" });
	f.state.calls = [base, { ...base, call_id: "next", arguments: JSON.stringify({ command }) }];
	expect((await list()).requests[0]).toMatchObject({ call_id: "next", actionable: true });
	await f.poll();
	expect(await f.proof()).toBe("x");
	f.state.calls = [{ ...base, call_id: "bad", arguments: { command, confirmed: true } }];
	expect((await f.list()).requests).toEqual([]);
	await f.poll();
	await f.poll();
	expect(f.receipts).toEqual([{ success: false, error: expect.stringContaining("invalid_arguments") }]);
	expect(await f.proof()).toBe("x");
});

isolated("浏览器批准前工作目录被替换时，原确认不能启动命令", async () => {
	const f = await fixture();
	const dir = join(f.root, "work");
	await mkdir(dir);
	f.state.calls = [{ ...base, arguments: { command, cwd: "work" } }];
	const [request] = (await f.list()).requests;
	await rename(dir, join(f.root, "old"));
	await mkdir(dir);
	await expect(f.submit({ batch_id: request!.batch_id, call_id: "c1", result: "allow" })).rejects.toMatchObject({
		code: "conflict",
	});
	expect(f.keys.size).toBe(0);
});

isolated("停止会话会取消已批准的前台命令，并按原调用标识回填取消结果", async () => {
	const f = await fixture();
	const pause = process.platform === "win32" ? "Start-Sleep -Seconds 30" : "sleep 30";
	f.state.calls = [{ ...base, arguments: { command: `${command}; ${pause}` } }];
	const [request] = (await f.list()).requests;
	const execution = f.submit({ batch_id: request!.batch_id, call_id: "c1", result: "allow" });
	try {
		await vi.waitFor(async () => expect(await f.proof()).toBe("x"));
		expect((await f.list()).requests[0]).toMatchObject({ actionable: false, status: "submitted" });
	} finally {
		f.api.cancelBash("s");
	}
	await execution;
	expect(f.receipts).toEqual([{ success: false, error: expect.stringContaining("cancelled") }]);
	expect(f.keys.size).toBe(1);
});

it("重启后已无本地目录，仍只给该会话原先登记的 Shell 回填撤权错误", async () => {
	const f = await fixture();
	const fileTool = createAgentsLocalFileTool({
		roots: new Map(),
		gateway: f.gateway,
		memberActive: f.memberActive,
		mutations: createSessionMutations(async () => false),
		results: {
			has: async (_session, key) => f.keys.has(key),
			claim: async (_session, key) => {
				f.keys.add(key);
				return true;
			},
		},
	});
	f.state.explicitLocalTools = false;
	const sync = () => fileTool.fulfill("s", "catalog", "owner", new AbortController().signal);
	await sync();
	expect(f.receipts).toHaveLength(0);
	f.state.explicitLocalTools = true;
	await sync();
	await sync();
	expect(f.receipts).toEqual([{ success: false, error: expect.stringContaining("permission_denied") }]);
	await expect(f.proof()).rejects.toMatchObject({ code: "ENOENT" });
});

isolated("取消、撤权或切换工作区与占位并发时，命令不会启动且只回填一次", async () => {
	for (const reason of ["cancel", "revoke", "workspace"]) {
		const f = await fixture();
		const d = await f.decision("allow");
		f.beforeClaim.mockImplementationOnce(async () => {
			if (reason === "cancel") f.api.cancelBash("s");
			else if (reason === "revoke") f.memberActive.mockResolvedValue(false);
			else f.resolveDirectory.mockResolvedValue({ root: f.root, scopeId: "another-scope" });
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		await f.submit(d);
		await expect(f.proof()).rejects.toMatchObject({ code: "ENOENT" });
		expect(f.receipts).toEqual([
			{ success: false, error: expect.stringContaining(reason === "cancel" ? "cancelled" : "permission_denied") },
		]);
		expect(f.keys.size).toBe(1);
	}
});

it("会话没有可用目录时，轮询不展示命令并回填撤权结果", async () => {
	const f = await fixture();
	f.resolveDirectory.mockResolvedValue(undefined);
	expect((await f.list()).requests).toEqual([]);
	await f.poll();
	expect(f.receipts).toEqual([{ success: false, error: expect.stringContaining("permission_denied") }]);
});

isolated("重新选择同一目录后，之前展示的审批已经失效", async () => {
	const f = await fixture();
	const original = await f.decision("allow");
	f.resolveDirectory.mockResolvedValue({ root: f.root, scopeId: "scope", selectionId: "new-selection" });
	await expect(f.submit(original)).rejects.toMatchObject({ code: "conflict" });
	const fresh = await f.decision("allow");
	expect(fresh.batch_id).not.toBe(original.batch_id);
	await f.submit(fresh);
	expect(await f.proof()).toBe("x");
});

it("只有仍属于当前成员的持久化目录可以执行，切换会等正在运行的命令退出", async () => {
	const { root } = await fixture();
	await mkdir(join(root, "chosen"));
	await writeFile(join(root, "file.txt"), "text");
	const owner = { slug: "catalog", memberId: "owner" };
	const row = {
		session_api: "agents" as const,
		agent_slug: owner.slug,
		subject_id: owner.memberId,
		local_workspace_json: null as string | null,
	};
	const stop = vi.fn(async (_sessionId: string) => {});
	const workspaces = createLocalWorkspaces(
		{
			agentsChat: {
				enabled: true,
				bindings: new Map(),
				fileRoots: new Map([[owner.slug, { members: new Map([[owner.memberId, { root, bash: true }]]) }]]),
			},
		},
		{
			workspace: async () => row,
			setWorkspace: async (_id, json) => {
				row.local_workspace_json = json;
			},
		},
		async () => true,
		stop,
	);
	const current = () => workspaces.bashDirectory("s", root, owner);
	expect(await current()).toBeUndefined();
	await workspaces.set("s", root, { kind: "file", path: "file.txt" });
	expect(await current()).toBeUndefined();
	await workspaces.set("s", root, { kind: "directory", path: "chosen" });
	expect(await current()).toMatchObject({ root: join(root, "chosen") });
	expect(await workspaces.bashDirectory("s", root, { ...owner, memberId: "other" })).toBeUndefined();
	await rename(join(root, "chosen"), join(root, "previous"));
	await mkdir(join(root, "chosen"));
	expect(await current()).toBeUndefined();
	await workspaces.set("s", root, { kind: "directory", path: "chosen" });
	const previous = row.local_workspace_json;
	let release!: () => void;
	stop.mockReturnValueOnce(
		new Promise<void>((resolve) => {
			release = resolve;
		}),
	);
	const clearing = workspaces.set("s", root, null);
	expect(await current()).toBeUndefined();
	expect(row.local_workspace_json).toBe(previous);
	release();
	await clearing;
	expect(row.local_workspace_json).toBeNull();
});
