import { existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { workspaceBashAvailable } from "@openagentkit/collaboration-sdk/node";
import {
	LocalBashJobSchema,
	type LocalWorkspaceSelection,
	type SessionEvent,
	stopReasonOf,
	ToolApprovalsResponseSchema,
} from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { kitPath, openedStream, routeTestTimeoutMs, setup } from "./fixtures/agents-chat.ts";

const fetchBeforeFixture = globalThis.fetch;
const backgroundHoldMs = process.env.KIT_TEST_LONG_LOCAL_JOB === "1" ? 121_000 : 0;

async function bashSession() {
	const f = await setup(true);
	const { env, fileRoot, headers, open, services } = f;
	const member = (await services.memberAuth.resolve(headers.authorization.slice(7))).view.member!;
	const peer = await f.login("bash-peer");
	const config = loadConfig({
		...env,
		KIT_AGENTS_CHAT_FILE_ROOTS: JSON.stringify({
			pilot: { shared: fileRoot, member_roots: { [member.member_id]: { path: fileRoot, bash: true } } },
		}),
	});
	const { app, services: configuredServices } = open(config);
	async function create(auth: typeof headers, key: string, selection?: LocalWorkspaceSelection) {
		const resp = await app.request("/api/kit/sessions", {
			method: "POST",
			headers: auth,
			body: JSON.stringify({
				agent_slug: "pilot",
				local_workspace: selection,
				initial_message: { text: "检查本机工作区", client_message_id: key },
			}),
		});
		expect(resp.status).toBe(201);
		return ((await resp.json()) as { data: { session_id: string } }).data.session_id;
	}
	const id = await create(headers, "bash-owner", { kind: "directory", path: "." });
	const path = kitPath(id);
	const appRequest =
		(client = app, auth = headers) =>
		(suffix: string, method = "GET", body?: object) =>
			client.request(path + suffix, { method, headers: auth, ...(body && { body: JSON.stringify(body) }) });
	const request = appRequest();
	const restart = (current = config) => appRequest(open(current).app);
	return {
		...f,
		app,
		id,
		member,
		peer,
		create,
		request,
		restart,
		localWorkspaces: configuredServices.localWorkspaces,
		asPeer: appRequest(app, peer),
	};
}

type Request = Awaited<ReturnType<typeof bashSession>>["request"];
async function approvals(request: Request) {
	const response = await request("/tool-approvals");
	expect(response.status).toBe(200);
	const { data } = (await response.json()) as { data: unknown };
	return ToolApprovalsResponseSchema.parse(data);
}

type DecisionTarget = { batch_id: string; call_id: string };
function decide(request: Request, target: DecisionTarget, result: "allow" | "deny") {
	return request("/tool-approvals", "POST", { batch_id: target.batch_id, call_id: target.call_id, result });
}

const windows = process.platform === "win32";
const command = windows
	? "[IO.File]::AppendAllText('marker','x'); [Console]::Out.Write('ok'); [Console]::Error.Write('detail'); exit 17"
	: "printf x >> marker; printf ok; printf detail >&2; exit 17";
const bashCall = (id: string, text = command) => ({
	name: "local_bash",
	call_id: id,
	arguments: { command: text, cwd: "nested", timeout_ms: 6000 },
});

it(
	"本机命令只在有隔离、成员授权且选择目录的新会话中登记",
	async () => {
		const f = await bashSession();
		writeFileSync(join(f.fileRoot, "selected.txt"), "hello");
		const registersBash = (id: string) =>
			f.fake.inspectSession(id).agent!.tools.some((tool) => tool.name === "local_bash");
		expect(registersBash(f.id)).toBe(workspaceBashAvailable());
		expect(registersBash(await f.create(f.headers, "no-selection"))).toBe(false);
		expect(registersBash(await f.create(f.headers, "selected-file", { kind: "file", path: "selected.txt" }))).toBe(
			false,
		);
		expect(registersBash(await f.create(f.peer, "peer-selection", { kind: "directory", path: "." }))).toBe(false);
	},
	routeTestTimeoutMs,
);

const workspaceBash = it.skipIf(!workspaceBashAvailable());

workspaceBash.each(["file", "clear"] as const)(
	"批准前将工作区改为 %s 时停止本机命令",
	async (change) => {
		const f = await bashSession();
		const cwd = join(f.fileRoot, "nested");
		mkdirSync(cwd);
		writeFileSync(join(f.fileRoot, "selected.txt"), "selected");
		f.fake.requireTools(f.id, [bashCall("workspace-changed")]);
		const pending = (await approvals(f.request)).requests[0]!;
		await f.localWorkspaces.set(f.id, f.fileRoot, change === "file" ? { kind: "file", path: "selected.txt" } : null);
		expect((await decide(f.request, pending, "allow")).status).toBe(409);
		expect(existsSync(join(cwd, "marker"))).toBe(false);
	},
	routeTestTimeoutMs,
);

workspaceBash(
	"Agents API 只给明确授权的成员注册本机 Shell；混合调用逐条允许或拒绝",
	async () => {
		const f = await bashSession();
		const { fake, id, request } = f;
		const cwd = join(f.fileRoot, "nested");
		mkdirSync(cwd);
		const marker = join(cwd, "marker");
		const registered = (id: string) => fake.inspectSession(id).agent!.tools.map((tool) => tool.name);
		expect(registered(id)).toContain("local_bash");
		expect(fake.inspectSession(id).agent!.instructions).toContain("local_bash");
		expect(fake.inspectSession(id).agent!.instructions).not.toContain("local_write");
		expect(JSON.parse(fake.inspectSession(id).metadata!.kit_local_tools!)).toContain("local_bash");
		expect(registered(id)).not.toContain("local_write");
		const peerId = await f.create(f.peer, "bash-peer", { kind: "directory", path: "." });
		expect(registered(peerId)).not.toContain("local_bash");
		expect(fake.inspectSession(peerId).agent!.instructions).not.toContain("local_bash");
		expect((await f.app.request(`${kitPath(peerId)}/tool-approvals`, { headers: f.peer })).status).toBe(409);

		const stream = await openedStream(await request("/stream"));
		fake.requireTools(id, [
			bashCall("denied"),
			{ call_id: "auto-list", name: "local_glob", arguments: { pattern: "**/*" } },
			bashCall("allowed"),
		]);
		const notice = await stream.until((frame) => {
			if (frame?.event !== "event") return false;
			return stopReasonOf(JSON.parse(frame.data) as SessionEvent)?.type === "requires_action";
		});
		const first = (await approvals(request)).requests[0]!;
		expect(first).toMatchObject({
			call_id: "denied",
			name: "local_bash",
			tool_type: "local_bash",
			actionable: true,
			arguments: {
				command,
				workspace_root: realpathSync(f.fileRoot),
				cwd: realpathSync(cwd),
				shell: windows ? "pwsh" : "bash",
				executable: expect.any(String),
				timeout_ms: 6000,
			},
		});
		expect(stopReasonOf(JSON.parse(notice.data) as SessionEvent)).toMatchObject({
			pending_batch_id: first.batch_id,
			pending_call_ids: [first.call_id],
		});
		await vi.waitFor(() => expect(fake.toolResults(id)).toMatchObject([{ call_id: "auto-list", success: true }]));
		expect((await approvals(request)).requests[0]).toEqual(first);
		expect((await f.asPeer("/tool-approvals")).status).toBe(404);
		expect((await decide(f.asPeer, first, "allow")).status).toBe(404);
		expect(existsSync(marker)).toBe(false);

		expect((await decide(request, first, "deny")).status).toBe(202);
		expect(fake.toolResults(id).find((result) => result.call_id === "denied")).toMatchObject({
			success: false,
			turn_id: "turn_1",
		});
		expect(existsSync(marker)).toBe(false);
		const next = (await approvals(request)).requests[0]!;
		expect(next.call_id).toBe("allowed");
		const submissions = await Promise.all([decide(request, next, "allow"), decide(request, next, "allow")]);
		expect(submissions.map((r) => r.status).sort()).toEqual([202, 409]);
		expect(readFileSync(marker, "utf8")).toBe("x");
		const allowed = fake.toolResults(id).filter((r) => r.call_id === "allowed");
		expect(allowed).toHaveLength(1);
		expect(allowed[0]).toMatchObject({ turn_id: "turn_1", success: true });
		expect(JSON.parse(allowed[0]!.output!)).toMatchObject({
			stdout: "ok",
			stderr: "detail",
			exit_code: 17,
			truncated: false,
		});
		expect((await approvals(request)).requests.filter((r) => r.actionable)).toHaveLength(0);
		fake.complete(id);
		expect((await approvals(request)).requests).toHaveLength(0);
		await stream.close();
	},
	routeTestTimeoutMs,
);

workspaceBash(
	"撤销全部本机工具授权后，重连接管待处理命令并回填权限错误",
	async () => {
		const { env, fake, fileRoot, id, request, restart } = await bashSession();
		const cwd = join(fileRoot, "nested");
		mkdirSync(cwd);
		fake.requireTools(id, [bashCall("revoked")]);
		const approval = (await approvals(request)).requests[0]!;
		const revoked = restart(loadConfig({ ...env, KIT_AGENTS_CHAT_FILE_ROOTS: "{}" }));
		expect((await decide(revoked, approval, "allow")).status).toBe(409);
		const resumed = await openedStream(await revoked("/stream"));
		await vi.waitFor(() => {
			expect(fake.toolResults(id)).toMatchObject([
				{ turn_id: "turn_1", call_id: "revoked", success: false, error: expect.stringContaining("permission_denied") },
			]);
		});
		expect(existsSync(join(cwd, "marker"))).toBe(false);
		await resumed.close();
	},
	routeTestTimeoutMs,
);

workspaceBash(
	"Token 额度耗尽时禁止执行本机命令，成员仍可拒绝同一条命令",
	async () => {
		const { member, services, fake, fileRoot, id, request } = await bashSession();
		const cwd = join(fileRoot, "nested");
		mkdirSync(cwd);
		fake.requireTools(id, [bashCall("over-quota")]);
		const pending = (await approvals(request)).requests[0]!;
		await services.usageLimits.setMember(
			member.member_id,
			{ monthly_tokens: 1, daily_tokens: null, daily_active_seconds: null, monthly_active_seconds: null },
			"fixture",
		);
		fake.inspectSession(id).usage = { input_tokens: 10, output_tokens: 6 };
		const allow = await decide(request, pending, "allow");
		expect(allow.status).toBe(403);
		expect(await allow.json()).toMatchObject({ error: { code: "quota_exceeded" } });
		expect((await decide(request, pending, "deny")).status).toBe(202);
		expect(fake.toolResults(id)).toMatchObject([{ call_id: "over-quota", success: false }]);
		expect(existsSync(join(cwd, "marker"))).toBe(false);
	},
	routeTestTimeoutMs,
);

workspaceBash(
	"Agents API 复核批准时的命令、回合、登记来源和停止状态",
	async () => {
		const { id, fake, fileRoot, request } = await bashSession();
		mkdirSync(join(fileRoot, "nested"));
		const original = bashCall("same-id");
		fake.requireTools(id, [original]);
		const first = (await approvals(request)).requests[0]!;
		// 加入已有会话时上游只重发 connected；浏览器仍应收到当前待审批状态。
		const resumed = await openedStream(await request("/stream"));
		await resumed.until(
			(frame) => frame?.event === "event" && stopReasonOf(JSON.parse(frame.data))?.pending_batch_id === first.batch_id,
		);
		await resumed.close();
		fake.requireTools(id, [bashCall("same-id", command.replace("marker", "changed"))]);
		expect((await decide(request, first, "allow")).status).toBe(409);
		const changed = (await approvals(request)).requests[0]!;
		expect(changed.batch_id).not.toEqual(first.batch_id);
		const remote = fake.inspectSession(id);
		remote.required_actions![0]!.turn_id = "turn_replaced";
		expect((await decide(request, changed, "allow")).status).toBe(409);

		fake.requireTools(id, [original]);
		const last = (await approvals(request)).requests[0]!;
		// 旧快照只有 agent.tools，名字可能属于 Agent 自己的函数。
		const metadata = remote.metadata!.kit_local_tools;
		remote.environment = { type: "none" };
		delete remote.metadata!.kit_local_tools;
		expect((await decide(request, last, "allow")).status).toBe(409);
		remote.metadata!.kit_local_tools = metadata;
		remote.environment = { type: "openai_hosted" };
		expect((await request("/interrupt", "POST")).status).toBe(200);
		expect((await decide(request, last, "allow")).status).toBe(409);
		expect(existsSync(join(fileRoot, "nested", "marker"))).toBe(false);
		expect(existsSync(join(fileRoot, "nested", "changed"))).toBe(false);
		expect(fake.toolResults(id)).toHaveLength(0);
	},
	routeTestTimeoutMs,
);

workspaceBash(
	"Agents API 回填断线时，重启后相同调用不能再次运行命令或提交结果",
	async () => {
		const { fake, id, request, restart, fileRoot } = await bashSession();
		const nested = join(fileRoot, "nested");
		mkdirSync(nested);
		fake.requireTools(id, [bashCall("uncertain")]);
		const approval = (await approvals(request)).requests[0]!;
		fake.failNextToolResultResponse();
		const response = await decide(request, approval, "allow");
		expect(response.status).toBe(502);
		const marker = join(nested, "marker");
		expect(readFileSync(marker, "utf8")).toBe("x");
		unlinkSync(marker);

		const restarted = restart();
		const stream = await openedStream(await restarted("/stream"));
		expect((await approvals(restarted)).requests.filter((r) => r.actionable)).toHaveLength(0);
		expect((await decide(restarted, approval, "allow")).status).toBe(409);
		expect(fake.toolResults(id).map((r) => r.call_id)).toEqual(["uncertain"]);
		expect(existsSync(marker)).toBe(false);
		fake.complete(id);
		await stream.close();
	},
	routeTestTimeoutMs,
);

workspaceBash(
	"停止 Agents 会话也取消已经批准的本机前台命令",
	async () => {
		const { fake, id, request, fileRoot } = await bashSession();
		const cwd = join(fileRoot, "nested");
		mkdirSync(cwd);
		const slow = windows
			? "[IO.File]::WriteAllText('started','1'); Start-Sleep -Seconds 20; [IO.File]::WriteAllText('finished','1')"
			: "printf 1 > started; sleep 20; printf 1 > finished";
		fake.requireTools(id, [{ ...bashCall("long"), arguments: { command: slow, cwd: "nested", timeout_ms: 30000 } }]);
		const approval = (await approvals(request)).requests[0]!;
		const submission = decide(request, approval, "allow");
		await vi.waitFor(() => expect(existsSync(join(cwd, "started"))).toBe(true), { timeout: 3000 });
		expect((await request("/interrupt", "POST")).status).toBe(200);
		// 停止后上游已移除待处理动作，本次提交不能再交付成功的工具结果。
		expect((await submission).status).toBe(409);
		expect(existsSync(join(cwd, "finished"))).toBe(false);
		expect((await approvals(request)).requests).toHaveLength(0);
		expect(fake.toolResults(id)).toHaveLength(0);
	},
	routeTestTimeoutMs,
);

workspaceBash(
	"持续运行审批、重新打开任务卡、成员隔离和停止端口",
	async () => {
		const f = await bashSession();
		const nativeFetch = fetchBeforeFixture;
		writeFileSync(
			join(f.fileRoot, "dev.cjs"),
			`const server = require("node:http").createServer((_req,res) => res.end("kit-job-fixture"));
server.listen(0, "127.0.0.1", () => console.log("http://127.0.0.1:" + server.address().port));`,
		);
		writeFileSync(join(f.fileRoot, "package.json"), JSON.stringify({ scripts: { dev: "node dev.cjs" } }));
		const stream = await openedStream(await f.request("/stream"));
		f.fake.requireTools(f.id, [
			{ name: "local_bash", call_id: "start-server", arguments: { command: "pnpm dev", run_in_background: true } },
		]);
		const pending = (await approvals(f.request)).requests[0]!;
		expect(pending.arguments).toMatchObject({ action: "start", cwd: realpathSync(f.fileRoot) });
		expect((await decide(f.request, pending, "allow")).status).toBe(202);
		expect((await decide(f.request, pending, "allow")).status).toBe(409);
		const receipts = f.fake.toolResults(f.id).filter((row) => row.call_id === "start-server");
		expect(receipts).toHaveLength(1);
		const started = LocalBashJobSchema.parse(JSON.parse(receipts[0]!.output!));
		expect(started).toMatchObject({ url: expect.stringMatching(/^http:\/\//), status: "running" });
		expect(await (await nativeFetch(started.url!)).text()).toBe("kit-job-fixture");
		await stream.close();
		if (backgroundHoldMs) await new Promise((resolve) => setTimeout(resolve, backgroundHoldMs));
		const list = await f.request("/local-jobs");
		expect(list.status).toBe(200);
		const {
			data: { jobs },
		} = (await list.json()) as { data: { jobs: unknown[] } };
		expect(jobs).toHaveLength(1);
		const job = LocalBashJobSchema.parse(jobs[0]);
		expect(job).toMatchObject({ command: "pnpm dev", status: "running", url: expect.stringMatching(/^http:\/\//) });
		expect(job.job_id).toBe(started.job_id);
		const endpoint = `/local-jobs/${job.job_id}`;
		expect((await f.asPeer(`${endpoint}/logs`)).status).toBe(404);
		expect((await f.asPeer(`${endpoint}/stop`, "POST")).status).toBe(404);
		expect(await (await nativeFetch(job.url!)).text()).toBe("kit-job-fixture");
		const logs = await f.request(`${endpoint}/logs`);
		expect(await logs.json()).toMatchObject({
			data: { job: { job_id: job.job_id }, stdout: expect.stringContaining("http://") },
		});
		expect(await (await f.request(`${endpoint}/stop`, "POST")).json()).toMatchObject({ data: { status: "stopped" } });
		await vi.waitFor(async () => {
			await expect(nativeFetch(job.url!)).rejects.toThrow();
		});
		expect(await (await f.restart()("/local-jobs")).json()).toEqual({ data: { jobs: [] } });
	},
	45_000 + backgroundHoldMs,
);
