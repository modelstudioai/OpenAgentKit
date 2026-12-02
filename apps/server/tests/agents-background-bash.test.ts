import { mkdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { join } from "node:path";
import { workspaceBashAvailable } from "@openagentkit/collaboration-sdk/node";
import { type PlanResponse, ToolApprovalsResponseSchema } from "@openagentkit/sdk/protocol";
import { expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.ts";
import { kitPath, openedStream, routeTestTimeoutMs, setup } from "./fixtures/agents-chat.ts";

const workspaceBash = it.skipIf(!workspaceBashAvailable());

async function bashSession(selection = ".") {
	const { fake, env, headers, open, services, fileRoot } = await setup(true);
	const selectedRoot = join(fileRoot, selection);
	if (selection !== ".") mkdirSync(selectedRoot);
	const member = (await services.memberAuth.resolve(headers.authorization.slice(7))).view.member!;
	const {
		app,
		services: configured,
		close,
	} = open(
		loadConfig({
			...env,
			KIT_AGENTS_CHAT_FILE_ROOTS: JSON.stringify({
				pilot: { member_roots: { [member.member_id]: { path: fileRoot, bash: true } } },
			}),
		}),
	);
	const created = await app.request("/api/kit/sessions", {
		method: "POST",
		headers,
		body: JSON.stringify({
			agent_slug: "pilot",
			local_workspace: { kind: "directory", path: selection },
			initial_message: { text: "启动后台任务", client_message_id: "background-job" },
		}),
	});
	expect(created.status).toBe(201);
	const {
		data: { session_id: id },
	} = (await created.json()) as { data: { session_id: string } };
	const request = (suffix: string, method = "GET", body?: object) =>
		app.request(kitPath(id) + suffix, { method, headers, ...(body && { body: JSON.stringify(body) }) });
	return {
		id,
		member,
		fake,
		fileRoot,
		selectedRoot,
		request,
		localWorkspaces: configured.localWorkspaces,
		localJobs: configured.localJobs,
		closeKit: close,
	};
}

async function approvals(request: BashSession["request"]) {
	const response = await request("/tool-approvals");
	expect(response.status).toBe(200);
	const { data } = (await response.json()) as { data: unknown };
	return ToolApprovalsResponseSchema.parse(data);
}
function decide(
	request: BashSession["request"],
	target: { batch_id: string; call_id: string },
	result: "allow" | "deny",
) {
	return request("/tool-approvals", "POST", { batch_id: target.batch_id, call_id: target.call_id, result });
}

type BashSession = Awaited<ReturnType<typeof bashSession>>;
const backgroundCommand = "echo $$ >> job-pids; echo job-out; echo job-err >&2; exec /bin/sleep 90";

async function startBackground(f: BashSession, replay = false) {
	const call = {
		name: "local_bash",
		call_id: "start-job",
		arguments: { command: backgroundCommand, run_in_background: true },
	};
	f.fake.requireTools(f.id, [call]);
	const pending = (await approvals(f.request)).requests[0]!;
	expect(pending).toMatchObject({
		call_id: call.call_id,
		actionable: true,
		arguments: { command: backgroundCommand, workspace_root: realpathSync(f.selectedRoot) },
	});
	if (replay) expect(await f.localJobs.list(f.id, f.member.member_id)).toEqual({ jobs: [] });
	const submissions = await Promise.all(
		Array.from({ length: replay ? 2 : 1 }, () => decide(f.request, pending, "allow")),
	);
	expect(submissions.map((response) => response.status).sort()).toEqual(replay ? [202, 409] : [202]);
	const results = f.fake.toolResults(f.id).filter((result) => result.call_id === call.call_id);
	expect(results).toHaveLength(1);
	expect(results[0]).toMatchObject({ success: true });
	const job = JSON.parse(results[0]!.output!) as { job_id: string };
	expect(job.job_id).toEqual(expect.any(String));
	const marker = join(f.selectedRoot, "job-pids");
	await vi.waitFor(() => expect(readFileSync(marker, "utf8").trim()).toMatch(/^[1-9]\d*$/), { timeout: 3000 });
	const pid = Number(readFileSync(marker, "utf8").trim());
	expect(() => process.kill(pid, 0)).not.toThrow();
	return { jobId: job.job_id, pid };
}

async function expectJobExited(pid: number, timeout = 3000) {
	await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" })), {
		timeout,
		interval: 200,
	});
}

workspaceBash(
	"没有任务卡或 SSE 订阅时，所选目录被同名替换也会回收后台进程",
	async () => {
		const f = await bashSession("selected");
		const { pid } = await startBackground(f);
		f.fake.complete(f.id);
		renameSync(f.selectedRoot, join(f.fileRoot, "original"));
		mkdirSync(f.selectedRoot);
		await expectJobExited(pid, 36_000);
	},
	45_000,
);

workspaceBash(
	"后台命令只启动一次；模型可直接读取列表与日志，停止须另行批准",
	async () => {
		const f = await bashSession();
		const { jobId, pid } = await startBackground(f, true);
		const stream = await openedStream(await f.request("/stream"));
		try {
			const calls = [
				{ name: "local_bash", call_id: "view-jobs", arguments: { action: "list" } },
				{ name: "local_bash", call_id: "view-logs", arguments: { action: "logs", job_id: jobId } },
				{ name: "local_bash", call_id: "stop-job", arguments: { action: "stop", job_id: jobId } },
			];
			f.fake.requireTools(f.id, calls);
			await vi.waitFor(
				() =>
					expect(f.fake.toolResults(f.id).map((r) => r.call_id)).toEqual(
						expect.arrayContaining(["view-jobs", "view-logs"]),
					),
				{ timeout: 3000 },
			);
			const result = (id: string) => JSON.parse(f.fake.toolResults(f.id).find((r) => r.call_id === id)!.output!);
			expect(result("view-jobs")).toMatchObject({ jobs: [{ job_id: jobId, command: backgroundCommand }] });
			expect(result("view-logs")).toMatchObject({
				job: { job_id: jobId },
				stdout: "job-out\n",
				stderr: "job-err\n",
				truncated: false,
			});
			const [stop] = (await approvals(f.request)).requests;
			expect(stop).toMatchObject({ call_id: "stop-job", arguments: { action: "stop", job_id: jobId } });
			expect((await decide(f.request, stop!, "deny")).status).toBe(202);
			expect(() => process.kill(pid, 0)).not.toThrow();
			f.fake.requireTools(f.id, [{ ...calls[2]!, call_id: "stop-approved" }]);
			const [approved] = (await approvals(f.request)).requests;
			expect((await decide(f.request, approved!, "allow")).status).toBe(202);
			await expectJobExited(pid);
			expect(result("stop-approved")).toMatchObject({ job_id: jobId, status: "stopped" });
		} finally {
			f.fake.complete(f.id);
			await stream.close();
		}
	},
	routeTestTimeoutMs,
);

workspaceBash.each(["workspace", "delete", "shutdown"] as const)(
	"%s 时已完成启动审批的进程也随所属工作区释放",
	async (cause) => {
		const f = await bashSession();
		const { pid, jobId } = await startBackground(f);
		f.fake.complete(f.id);
		if (cause === "workspace") {
			mkdirSync(join(f.fileRoot, "second"));
			await f.localWorkspaces.set(f.id, f.fileRoot, { kind: "directory", path: "second" });
			expect(await f.localJobs.list(f.id, f.member.member_id)).toEqual({ jobs: [] });
			await expect(f.localJobs.logs(f.id, f.member.member_id, jobId)).rejects.toMatchObject({ code: "not_found" });
		} else if (cause === "delete") {
			const planned = await f.request("/plan", "POST", { action: "delete" });
			expect(planned.status).toBe(200);
			const { data: plan } = (await planned.json()) as { data: PlanResponse };
			expect((await f.request("", "DELETE", { plan_id: plan.plan_id, confirm_token: plan.confirm_token })).status).toBe(
				200,
			);
		} else {
			await f.closeKit();
		}
		await expectJobExited(pid);
	},
	routeTestTimeoutMs,
);
