import { randomBytes, randomUUID } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createExampleDeviceWorker } from "../examples/device-worker-example.js";
import {
	assertWorkerSettled,
	connectDeviceApplication,
	createDeviceWorker,
	type DeviceAssignment,
	type DeviceWorkerOptions,
	type Driver,
	type WorkerPhase,
} from "../src/worker.js";

type Worker = Awaited<ReturnType<typeof createDeviceWorker>>;
let temp: string;
let home: string;
let workers: Worker[];
vi.mock("node:os", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:os")>()),
	homedir: () => home,
}));
beforeEach(() => {
	temp = realpathSync(mkdtempSync(join(tmpdir(), "kit-device-")));
	home = temp;
	workers = [];
});
afterEach(() => {
	for (const worker of workers) worker.close();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	rmSync(temp, { recursive: true, force: true });
});

function fixture(agents = ["qoder", "codex"], defaultAgent = "codex", write = false) {
	const workspace = join(temp, "work");
	mkdirSync(workspace);
	writeFileSync(join(workspace, "verification.txt"), "VERIFY-isolated");
	const state = join(temp, "device");
	const code = randomBytes(32).toString("base64url"),
		token = randomBytes(32).toString("base64url");
	const deviceId = randomUUID();
	const job: DeviceAssignment = {
		deviceId,
		project: "demo",
		jobId: randomUUID(),
		agent: "qoder",
		lease: randomBytes(32).toString("base64url"),
		write: false,
		objective: "只读核对文件内容",
		path: "verification.txt",
		expiresAt: Date.now() + 100_000,
	};
	const claims: unknown[] = [];
	const matches: boolean[] = [];
	const calls: string[] = [],
		submitted: string[] = [],
		rejections: string[] = [],
		traces: string[] = [],
		ready: string[][] = [];
	const response = (data: unknown) => Response.json({ data });
	const stateInfo = {
		claim: true,
		autoWrite: undefined as boolean | undefined,
		lookup: undefined as string | undefined,
		conflict: "",
		unavailable: "",
		cancel: false,
		revoked: false,
		ackLost: false,
		settled: true,
		lostStart: false,
		started: false,
		offline: false,
		onResult: undefined as ((jobId: string) => Promise<Response>) | undefined,
	};
	const leases = new Map<string, string>();
	function permit(endpoint: string, request: string) {
		if (endpoint === "reject") rejections.push(request);
		if (endpoint === "start") {
			stateInfo.started = true;
			if (stateInfo.lostStart) throw new Error("offline");
		}
		if (endpoint !== "result") return response({ ok: true });
		submitted.push(request);
		if (stateInfo.onResult) return stateInfo.onResult(JSON.parse(request).jobId);
		if (stateInfo.ackLost) throw new Error("offline");
		return response({
			receipt: "saved",
			settled: stateInfo.settled,
			state: stateInfo.settled ? "delivered" : "posting",
		});
	}
	function heartbeat(agents: string[], match?: { found: boolean }) {
		ready.push(agents);
		if (stateInfo.offline) throw new Error("offline");
		if (match) matches.push(match.found);
		const lookup = stateInfo.lookup && { id: randomUUID(), path: stateInfo.lookup };
		stateInfo.lookup = undefined;
		return response({ cancelled: stateInfo.cancel && stateInfo.started, lookup });
	}
	function claim(body: unknown) {
		claims.push(body);
		if (!stateInfo.claim) return response(null);
		leases.set(job.jobId, job.lease);
		return response(job);
	}
	function rejection(endpoint: string) {
		if (stateInfo.revoked && endpoint !== "result") return 401;
		if (stateInfo.conflict === endpoint) return 409;
		if (stateInfo.unavailable === endpoint) return 502;
	}
	const server = vi.fn(async (url: string, init: RequestInit) => {
		const endpoint = url.split("/").at(-1)!;
		const body = JSON.parse(String(init.body));
		calls.push(endpoint);
		expect(url).toBe(`https://relay.example/api/kit/device-worker/${endpoint}`);
		expect(init.redirect).toBe("error");
		const auth = new Headers(init.headers).get("authorization");
		if (endpoint === "pair") {
			expect(auth).toBeNull();
			expect(body).toEqual({ code });
			return response({
				deviceId,
				token,
				scope: { project: job.project, name: "book", agents, defaultAgent, write, autoWrite: stateInfo.autoWrite },
			});
		}
		expect(auth).toBe(`Bearer ${token}`);
		const status = rejection(endpoint);
		if (status) return new Response(null, { status });
		if (endpoint === "exchange") return response(body.input);
		if (endpoint === "heartbeat") return heartbeat(body.ready, body.match);
		if (endpoint === "claim") return claim(body);
		expect(leases.get(body.jobId)).toBe(body.lease);
		return permit(endpoint, String(init.body));
	});
	vi.stubGlobal("fetch", server);
	const execute = vi.fn<Driver>(async () => ({ status: "done", text: "synthetic-response" }));
	async function connect(opts: Partial<DeviceWorkerOptions> = {}) {
		const worker = await createDeviceWorker({
			url: "https://relay.example",
			state,
			workspace,
			code: workers.length ? undefined : code,
			drivers: { qoder: execute },
			waitMs: 0,
			heartbeatMs: 15,
			onPhase: (phase, info) => {
				traces.push(JSON.stringify({ phase, ...info }));
			},
			...opts,
		});
		workers.push(worker);
		return worker;
	}
	return {
		connect,
		claims,
		matches,
		job,
		calls,
		code,
		token,
		workspace,
		state,
		execute,
		submitted,
		rejections,
		traces,
		ready,
		stateInfo,
	};
}

it("心跳时间仅来自本实例成功的响应，断线和重启不会伪造在线", async () => {
	const f = fixture();
	const worker = await f.connect();
	expect(worker.lastHeartbeatAt).toBeUndefined();
	await worker.poll();
	const beat = worker.lastHeartbeatAt;
	expect(beat).toBeGreaterThan(0);
	f.stateInfo.offline = true;
	await expect(worker.poll()).rejects.toThrow("connection_lost");
	expect(worker.lastHeartbeatAt).toBe(beat);
	worker.close();
	expect((await f.connect()).lastHeartbeatAt).toBeUndefined();
});

it("只配对一次，独立私有凭据和本地账本防止同一作业再次开工", async () => {
	const f = fixture();
	const worker = await f.connect();
	await expect(f.connect()).rejects.toThrow("state_busy");
	expect(await worker.poll()).toBe(true);
	expect(f.calls).toEqual(["pair", "heartbeat", "claim", "ack", "heartbeat", "start", "heartbeat", "result"]);
	expect(f.ready[0]).toEqual(["qoder"]);
	expect(f.execute).toHaveBeenCalledOnce();
	worker.close();
	const db = join(f.state, "device.sqlite");
	expect(statSync(db).mode & 0o777).toBe(0o600);
	expect(statSync(f.state).mode & 0o777).toBe(0o700);
	for (const value of [f.code, f.job.objective, "synthetic-response"])
		expect(readFileSync(db).includes(value)).toBe(false);
	for (const value of [f.code, f.token, f.job.lease, f.job.objective, "synthetic-response"])
		expect(f.traces.join("")).not.toContain(value);
	await expect(f.connect({ url: "https://different.example" })).rejects.toThrow("pairing_scope_changed");
	await expect(f.connect({ code: f.code })).rejects.toThrow("already_paired");
	f.job.lease = randomBytes(32).toString("base64url");
	expect(await (await f.connect()).poll()).toBe(false);
	expect(f.execute).toHaveBeenCalledOnce();
	expect(f.calls.filter((x) => x === "pair")).toHaveLength(1);
});

it.each(["claimed", "ack", "started", "result", "before-submit", "after-submit"] as WorkerPhase[])(
	"在 %s 中断后只恢复尚未执行的作业或原回执",
	async (phase) => {
		const f = fixture();
		const worker = await f.connect({
			onPhase: (at) => {
				if (at === phase) throw new Error("disconnect");
			},
		});
		await expect(worker.poll()).rejects.toThrow("disconnect");
		worker.close();
		if (phase === "claimed" || phase === "ack") f.job.lease = randomBytes(32).toString("base64url");
		const resumed = await f.connect();
		expect(await resumed.poll()).toBe(true);
		expect(f.execute).toHaveBeenCalledTimes(phase === "started" ? 0 : 1);
		expect(f.calls.filter((x) => x === "start")).toHaveLength(1);
		expect(f.submitted.length).toBe(phase === "after-submit" ? 2 : 1);
		expect(new Set(f.submitted).size).toBe(1);
		expect(JSON.parse(f.submitted[0]!).status).toBe(phase === "started" ? "unknown" : "done");
	},
);

it("许可回执丢失后只报未知，不恢复启动", async () => {
	const f = fixture();
	const worker = await f.connect();
	f.stateInfo.lostStart = true;
	await expect(worker.poll()).rejects.toThrow("connection_lost");
	expect(await worker.poll()).toBe(true);
	expect(f.execute).not.toHaveBeenCalled();
	expect(f.submitted.map((s) => JSON.parse(s).status)).toEqual(["unknown"]);
});

it("已确认接单但未启动时，同一任务不能通过换租约偷偷替换正文", async () => {
	const f = fixture();
	const worker = await f.connect({
		onPhase: (phase) => {
			if (phase === "ack") throw Error("offline");
		},
	});
	await expect(worker.poll()).rejects.toThrow("offline");
	worker.close();
	f.job.lease = randomBytes(32).toString("base64url");
	f.job.objective = "changed";
	expect(await (await f.connect()).poll()).toBe(false);
	expect(f.execute).not.toHaveBeenCalled();
	expect(f.calls).not.toContain("start");
});

it("临时网络中断不取消已获许可的只读任务", async () => {
	const f = fixture();
	f.execute.mockImplementationOnce(async (_job, { signal }) => {
		f.stateInfo.offline = true;
		await sleep(70, undefined, { signal });
		f.stateInfo.offline = false;
		return { status: "done", text: "original" };
	});
	const worker = await f.connect();
	expect(await worker.poll()).toBe(true);
	expect(f.ready.length).toBeGreaterThan(3);
	expect(f.execute).toHaveBeenCalledOnce();
	expect(f.submitted.map((v) => JSON.parse(v))).toEqual([
		{ jobId: f.job.jobId, lease: f.job.lease, status: "done", text: "original" },
	]);
});

it("同名目录被替换后，当前 Worker 和用旧状态重启的 Worker 均拒绝执行", async () => {
	const f = fixture();
	const worker = await f.connect();
	renameSync(f.workspace, join(temp, "old"));
	mkdirSync(f.workspace);
	await expect(worker.poll()).rejects.toThrow("workspace_changed");
	worker.close();
	await expect(f.connect()).rejects.toThrow("pairing_scope_changed");
	expect(f.execute).not.toHaveBeenCalled();
});

it("完成回执丢失或未结算时跨重启提交相同结果，409 后只保留待核对证据", async () => {
	const f = fixture();
	let now = Date.now();
	vi.spyOn(Date, "now").mockImplementation(() => now);
	const worker = await f.connect();
	f.stateInfo.ackLost = true;
	await expect(worker.poll()).rejects.toThrow("connection_lost");
	worker.close();
	f.stateInfo.ackLost = false;
	f.stateInfo.claim = false;
	f.stateInfo.settled = false;
	const resumed = await f.connect();
	expect(await resumed.poll()).toBe(false);
	expect(f.submitted).toHaveLength(1);
	now += 1000;
	expect(await resumed.poll()).toBe(false);
	expect(f.submitted).toHaveLength(2);
	expect(new Set(f.submitted).size).toBe(1);
	f.stateInfo.conflict = "result";
	expect(await resumed.poll()).toBe(false);
	now += 1000;
	expect(await resumed.poll()).toBe(false);
	expect(f.traces.at(-1)).toContain("review");
	f.stateInfo.conflict = "";
	expect(await resumed.poll()).toBe(false);
	expect(f.submitted).toHaveLength(2);
	expect(f.execute).toHaveBeenCalledOnce();
});

it("单步轮询按作业限频，对账未完成也可为其他作业领单和结算", async () => {
	const f = fixture();
	let now = Date.now();
	vi.spyOn(Date, "now").mockImplementation(() => now);
	const worker = await f.connect();
	const first = f.job.jobId;
	f.stateInfo.settled = false;
	expect(await worker.poll()).toBe(false);
	const second = randomUUID();
	Object.assign(f.job, { jobId: second, lease: randomBytes(32).toString("base64url") });
	expect(await worker.poll()).toBe(false);
	f.stateInfo.claim = false;
	for (let i = 0; i < 3; i++) expect(await worker.poll()).toBe(false);
	expect(f.calls.filter((c) => c === "claim")).toHaveLength(5);
	expect(f.submitted).toHaveLength(2);
	now += 1000;
	expect(await worker.poll()).toBe(false);
	f.stateInfo.settled = true;
	expect(await worker.poll()).toBe(false);
	expect(await worker.poll()).toBe(true);
	expect(f.submitted.map((row) => JSON.parse(row).jobId)).toEqual([first, second, first, second]);
	expect(new Set(f.submitted).size).toBe(2);
	expect(f.execute).toHaveBeenCalledTimes(2);
});

it("常驻模式下慢回执不中断心跳和下一单，对账可在后续驱动执行时完成，驱动只串行运行", async () => {
	const f = fixture();
	const stop = new AbortController();
	const first = f.job.jobId;
	const second = randomUUID();
	function milestone() {
		let resolve!: () => void;
		const promise = new Promise<void>((done) => {
			resolve = done;
		});
		return { promise, resolve };
	}
	const secondStarted = milestone();
	const firstSettled = milestone();
	const deadline = AbortSignal.timeout(2000);
	const timeout = new Promise<void>((resolve) => deadline.addEventListener("abort", () => resolve(), { once: true }));
	const trace: string[] = [];
	let attempts = 0;
	let now = Date.now();
	vi.spyOn(Date, "now").mockImplementation(() => now);
	f.stateInfo.onResult = async (jobId) => {
		if (jobId === first && ++attempts === 1) {
			await Promise.race([secondStarted.promise, timeout]);
			trace.push("posting");
			return Response.json({ data: { receipt: first, state: "posting", settled: false } });
		}
		return Response.json({ data: { receipt: jobId, state: "delivered", settled: true } });
	};
	f.execute.mockImplementation(async (job) => {
		trace.push(`start-${job.jobId}`);
		if (job.jobId === first) {
			Object.assign(f.job, { jobId: second, lease: randomBytes(32).toString("base64url") });
		} else {
			f.stateInfo.claim = false;
			secondStarted.resolve();
			await sleep(50);
			now += 1000;
			await Promise.race([firstSettled.promise, timeout]);
		}
		trace.push(`end-${job.jobId}`);
		return { status: "done", text: job.jobId };
	});
	const worker = await f.connect({
		onPhase(phase, { jobId }) {
			if (phase !== "settled") return;
			trace.push(`settled-${jobId}`);
			if (jobId === first) firstSettled.resolve();
			else stop.abort();
		},
	});
	await worker.run(AbortSignal.any([stop.signal, deadline]));
	expect(trace).toEqual([
		`start-${first}`,
		`end-${first}`,
		`start-${second}`,
		"posting",
		`settled-${first}`,
		`end-${second}`,
		`settled-${second}`,
	]);
	expect(f.ready.length).toBeGreaterThan(6);
	expect(f.submitted).toHaveLength(3);
	expect(f.submitted[0]).toBe(f.submitted[1]);
});

it.each(["ack", "start"])("服务端 %s 拒绝时不启动", async (endpoint) => {
	const f = fixture();
	const worker = await f.connect();
	f.stateInfo.conflict = endpoint;
	await expect(worker.poll()).rejects.toMatchObject({ status: 409 });
	expect(f.execute).not.toHaveBeenCalled();
	expect(f.submitted).toHaveLength(0);
});

it.each([409, 502])("开工许可冲突后仅对同一任务的新租约拒单，重启后不重跑也不阻塞下一单 (%d)", async (status) => {
	const f = fixture();
	const first = await f.connect();
	if (status === 409) f.stateInfo.conflict = "start";
	else f.stateInfo.unavailable = "start";
	await expect(first.poll()).rejects.toMatchObject({ status });
	first.close();
	f.stateInfo.conflict = "";
	f.stateInfo.unavailable = "";
	const second = await f.connect();
	if (status === 502) {
		// 许可未知时只交原租约的未知回执。服务端没有许可记录，拒绝这笔回执。
		f.stateInfo.conflict = "result";
		expect(await second.poll()).toBe(false);
		f.stateInfo.conflict = "";
		expect(f.calls).toContain("result");
	}
	expect(await second.poll()).toBe(false);
	expect(f.rejections).toHaveLength(0);
	f.job.lease = randomBytes(32).toString("base64url");
	await second.poll();
	expect(f.rejections.map((r) => JSON.parse(r))).toEqual([
		{ jobId: f.job.jobId, lease: f.job.lease, reason: "invalid_target" },
	]);
	expect(f.execute).not.toHaveBeenCalled();
	expect(f.calls.filter((v) => v === "start")).toHaveLength(1);
	Object.assign(f.job, { jobId: randomUUID(), lease: randomBytes(32).toString("base64url") });
	expect(await second.poll()).toBe(true);
	expect(f.execute).toHaveBeenCalledOnce();
});

it("常驻模式撤权后停止领单并等待已经落盘的迟到回执", async () => {
	const f = fixture();
	const phases: WorkerPhase[] = [];
	f.stateInfo.onResult = async (jobId) => {
		await sleep(40);
		return Response.json({ data: { receipt: jobId, state: "revoked", settled: true } });
	};
	const worker = await f.connect({
		onPhase(phase) {
			phases.push(phase);
			if (phase === "result") f.stateInfo.revoked = true;
		},
	});
	await expect(worker.run(AbortSignal.timeout(2000))).rejects.toMatchObject({ status: 401 });
	expect(phases).toContain("settled");
	expect(f.submitted).toHaveLength(1);
	expect(f.calls.filter((v) => v === "claim")).toHaveLength(1);
	expect(f.execute).toHaveBeenCalledOnce();
});

async function deferredBeforeRevocation() {
	const f = fixture();
	vi.spyOn(Date, "now").mockReturnValue(Date.now());
	const worker = await f.connect();
	f.stateInfo.settled = false;
	expect(await worker.poll()).toBe(false);
	Object.assign(f.job, { jobId: randomUUID(), lease: randomBytes(32).toString("base64url") });
	f.stateInfo.ackLost = true;
	await expect(worker.poll()).rejects.toThrow("connection_lost");
	expect(f.submitted).toHaveLength(2);
	f.stateInfo.revoked = true;
	return { f, worker };
}

it("撤权收尾逐笔核对未结算和断网延期结果，每笔最多再交一次", async () => {
	const { f, worker } = await deferredBeforeRevocation();
	const previous = [...f.submitted];
	f.stateInfo.onResult = async (jobId) => {
		const settled = jobId === f.job.jobId;
		return Response.json({ data: { receipt: jobId, state: settled ? "revoked" : "posting", settled } });
	};
	await expect(worker.run(AbortSignal.timeout(1000))).rejects.toMatchObject({ status: 401 });
	expect(f.submitted).toEqual([...previous, ...previous]);
	expect(f.traces.filter((t) => t.includes("settled"))).toHaveLength(1);
	expect(f.calls.filter((v) => v === "claim")).toHaveLength(2);
	expect(f.execute).toHaveBeenCalledTimes(2);
});

it("撤权收尾收到外部停止后不再提交下一笔延期结果", async () => {
	const { f, worker } = await deferredBeforeRevocation();
	const stop = new AbortController();
	f.stateInfo.onResult = async (jobId) => {
		stop.abort();
		return Response.json({ data: { receipt: jobId, state: "revoked", settled: true } });
	};
	await worker.run(AbortSignal.any([stop.signal, AbortSignal.timeout(1000)]));
	expect(stop.signal.aborted).toBe(true);
	expect(f.submitted).toHaveLength(3);
	expect(f.traces.some((t) => t.includes("settled"))).toBe(false);
	expect(f.execute).toHaveBeenCalledTimes(2);
});

it("执行期间心跳感知取消，迟到结果不能覆盖取消状态", async () => {
	const f = fixture();
	f.execute.mockImplementationOnce(async (_job, { signal }) => {
		f.stateInfo.cancel = true;
		await sleep(500, undefined, { signal }).catch(() => {});
		return { status: "done", text: "late" };
	});
	const worker = await f.connect();
	expect(await worker.poll()).toBe(true);
	expect(f.execute).toHaveBeenCalledOnce();
	expect(f.submitted.map((s) => JSON.parse(s).status)).toEqual(["cancelled"]);
});

it("家目录不存在时独立工作区仍可配对和重启，显式家目录模式拒绝启动", async () => {
	const f = fixture();
	home = join(temp, "missing-home");
	await expect(f.connect({ homeWorkspace: true, acceptTarget: () => true })).rejects.toThrow("unsafe_workspace");
	expect(f.calls).toEqual([]);
	const worker = await f.connect();
	worker.close();
	const resumed = await f.connect();
	expect(resumed.deviceId).toBe(worker.deviceId);
	expect(f.calls).toEqual(["pair"]);
	await resumed.poll();
	expect(f.execute).toHaveBeenCalledOnce();
});

it("家目录由符号链接指向工作区时也必须显式授权", async () => {
	const f = fixture();
	home = join(temp, "home-alias");
	symlinkSync(f.workspace, home);
	await expect(f.connect()).rejects.toThrow("unsafe_workspace");
	expect(f.calls).toEqual([]);
});

it("家目录必须显式绑定真实路径和目标策略，重启也不能沿用隐式授权", async () => {
	const f = fixture();
	const alias = join(temp, "alias");
	symlinkSync(temp, alias);
	const opts = { homeWorkspace: true, workspace: temp, acceptTarget: () => true };
	await expect(f.connect({ workspace: temp })).rejects.toThrow("unsafe_workspace");
	await expect(f.connect({ ...opts, acceptTarget: undefined })).rejects.toThrow("unsafe_workspace");
	await expect(f.connect({ ...opts, workspace: alias })).rejects.toThrow("unsafe_workspace");
	await expect(f.connect({ ...opts, workspace: f.workspace })).rejects.toThrow("unsafe_workspace");
	await expect(f.connect({ ...opts, state: temp })).rejects.toThrow("workspace_overlaps_state");
	expect(f.calls).toEqual([]);
	const worker = await f.connect(opts);
	worker.close();
	await expect(f.connect({ workspace: temp })).rejects.toThrow("unsafe_workspace");
	expect((await f.connect(opts)).deviceId).toBe(worker.deviceId);
	expect(f.calls).toEqual(["pair"]);
});

it("家目录探测、读和写均在宿主回调前排除账本和点目录，保留普通文件及无路径只读任务", async () => {
	const f = fixture(undefined, undefined, true);
	f.stateInfo.autoWrite = true;
	mkdirSync(join(f.workspace, ".private"));
	writeFileSync(join(f.workspace, ".private", "file"), "synthetic");
	writeFileSync(join(f.workspace, ".note"), "synthetic");
	symlinkSync(f.state, join(temp, "linked"));
	const locate = vi.fn(() => true);
	const acceptTarget = vi.fn(() => true);
	const allowWrite = vi.fn(() => true);
	const worker = await f.connect({
		homeWorkspace: true,
		workspace: temp,
		autoWrite: true,
		acceptTarget,
		allowWrite,
		locate,
	});
	async function submit(path?: string, write = false) {
		Object.assign(f.job, { jobId: randomUUID(), path, write });
		await worker.poll();
	}
	const blocked = ["device", "./device/device.sqlite", "linked/owner.sqlite", "work/.private", "work/.private/file"];
	for (const path of blocked) {
		f.stateInfo.lookup = path;
		await submit(path);
		await submit(path, true);
	}
	expect(f.matches).toEqual(blocked.map(() => false));
	expect(f.rejections).toHaveLength(blocked.length * 2);
	expect(f.calls).not.toContain("ack");
	for (const hook of [locate, acceptTarget, allowWrite, f.execute]) expect(hook).not.toHaveBeenCalled();
	f.stateInfo.lookup = "work/verification.txt";
	await submit();
	await submit("work/verification.txt", true);
	await submit("work/.note");
	expect(f.claims.at(-1)).toEqual({ waitMs: 0, autoWrite: true });
	expect(locate).toHaveBeenCalledWith("work/verification.txt");
	expect(f.matches.at(-1)).toBe(true);
	expect(f.execute.mock.calls.map(([job]) => job.path)).toEqual([undefined, "work/verification.txt", "work/.note"]);
});

it("账本目录移动后依旧按目录身份阻止路径探测", async () => {
	const f = fixture();
	const locate = vi.fn(() => true);
	const worker = await f.connect({ homeWorkspace: true, workspace: temp, acceptTarget: () => true, locate });
	f.stateInfo.claim = false;
	f.stateInfo.lookup = "moved/device.sqlite";
	renameSync(f.state, join(temp, "moved"));
	await worker.poll();
	await worker.poll();
	expect(f.matches).toEqual([false]);
	expect(locate).not.toHaveBeenCalled();
});

it.each([
	{ path: "device", replaced: false },
	{ path: "DEVICE", replaced: false },
	{ path: "new.txt", replaced: false },
	{ path: "new.txt", replaced: true },
])("家目录账本迁移后禁止新建 $path，原位置出现新目录=$replaced", async ({ path, replaced }) => {
	const f = fixture(undefined, undefined, true);
	// new.txt 在首次检查时就不存在，用它验证 ACK 前仍会重新核对账本目录身份。
	Object.assign(f.job, { path, write: true, objective: "新建单个根文件" });
	const moved = join(temp, "moved");
	const acceptTarget = vi.fn(() => true);
	const allowWrite = vi.fn(() => true);
	const allowCreate = vi.fn(() => true);
	const server = vi.mocked(fetch);
	const request = server.getMockImplementation()!;
	const worker = await f.connect({
		homeWorkspace: true,
		workspace: temp,
		acceptTarget,
		allowWrite,
		allowCreate,
		onPhase(phase) {
			if (phase !== "claimed") return;
			renameSync(f.state, moved);
			if (replaced) mkdirSync(f.state, { mode: 0o700 });
			// 让原账本只在目标核对时离开，设备作出决定后复原，以便 SQLite 持久化拒单。
			server.mockImplementationOnce((...args) => {
				if (replaced) renameSync(f.state, join(temp, "replacement"));
				renameSync(moved, f.state);
				return request(...args);
			});
		},
	});
	await worker.poll();
	expect(f.rejections).toHaveLength(1);
	expect(f.calls).not.toContain("ack");
	for (const hook of [acceptTarget, allowWrite, allowCreate, f.execute]) expect(hook).not.toHaveBeenCalled();
});

it("非回环 HTTP、工作区重叠或任务身份不合法时不提交确认或拒绝", async () => {
	const f = fixture();
	await expect(f.connect({ url: "http://relay.example" })).rejects.toThrow("invalid_origin");
	await expect(f.connect({ state: join(f.workspace, "state") })).rejects.toThrow("workspace_overlaps_state");
	expect(f.calls).toHaveLength(0);
	const worker = await f.connect();
	const valid = { ...f.job };
	for (const invalid of [
		{ agent: "codex" },
		{ deviceId: randomUUID() },
		{ project: "foreign" },
		{ lease: "bad" },
		{ jobId: "not-a-uuid" },
		{ expiresAt: Date.now() - 1 },
	]) {
		Object.assign(f.job, valid, invalid, { write: true });
		await expect(worker.poll()).rejects.toThrow("unauthorized_job");
	}
	expect(f.execute).not.toHaveBeenCalled();
	expect(f.calls).not.toContain("ack");
	expect(f.calls).not.toContain("reject");
});

it("不可执行的已领作业在 ACK 前拒绝，只上报原因，后续合法任务仍可开工", async () => {
	const f = fixture();
	symlinkSync(f.state, join(f.workspace, "link"));
	const invalid = ["../private", "link", "/tmp/secret", "missing.txt", "verification.txt/other"];
	const expected: object[] = [];
	const stop = new AbortController();
	f.job.write = true;
	function advance() {
		const { jobId, lease, write } = f.job;
		expected.push({ jobId, lease, reason: write ? "read_only" : "invalid_target" });
		Object.assign(f.job, {
			jobId: randomUUID(),
			lease: randomBytes(32).toString("base64url"),
			write: false,
			path: invalid.shift() ?? "verification.txt",
		});
	}
	const worker = await f.connect({
		onPhase(phase) {
			if (phase === "review") advance();
			if (phase === "result") f.stateInfo.claim = false;
			if (phase === "settled") stop.abort();
		},
	});
	await worker.run(AbortSignal.any([stop.signal, AbortSignal.timeout(1000)]));
	expect(f.rejections.map((row) => JSON.parse(row))).toEqual(expected);
	expect(expected).toHaveLength(6);
	expect(f.calls.filter((x) => ["ack", "start", "result"].includes(x))).toEqual(["ack", "start", "result"]);
	expect(f.execute).toHaveBeenCalledOnce();
	expect(f.execute.mock.calls[0]?.[0].jobId).toBe(f.job.jobId);
});

it.each([false, true])("隔离规划遵守本机目标限制且不进入普通执行器，允许=%s", async (allowed) => {
	const f = fixture();
	f.job.plan = true;
	delete f.job.path;
	const planner = vi.fn<Driver>(async () => ({ status: "done", text: "synthetic-choice" }));
	const worker = await f.connect({ planner, acceptTarget: () => allowed });
	await worker.poll();
	expect(planner).toHaveBeenCalledTimes(allowed ? 1 : 0);
	expect(f.execute).not.toHaveBeenCalled();
	expect(f.calls.includes("ack")).toBe(allowed);
	expect(f.calls.includes("start")).toBe(allowed);
});

it("开工前拒绝且没有待交结果时可以解除配对", async () => {
	const f = fixture();
	const worker = await f.connect({ acceptTarget: () => false });
	await worker.poll();
	worker.close();
	expect(f.execute).not.toHaveBeenCalled();
	expect(() => assertWorkerSettled(f.state)).not.toThrow();
});

it("回执丢失后禁止销毁账本，重启补交成功后才允许解除配对", async () => {
	const f = fixture();
	const first = await f.connect();
	f.stateInfo.ackLost = true;
	await expect(first.poll()).rejects.toThrow();
	first.close();
	expect(() => assertWorkerSettled(f.state)).toThrow("unsettled_jobs");
	vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
	f.stateInfo.ackLost = false;
	f.stateInfo.claim = false;
	const next = await f.connect();
	await next.poll();
	next.close();
	expect(f.execute).toHaveBeenCalledOnce();
	expect(f.submitted).toHaveLength(2);
	expect(() => assertWorkerSettled(f.state)).not.toThrow();
});

it("程序化入口无驱动时拒绝初始化，不能退回示例执行器或消耗配对码", async () => {
	const f = fixture();
	await expect(f.connect({ drivers: undefined })).rejects.toThrow("drivers_required");
	await expect(f.connect({ drivers: {} })).rejects.toThrow("drivers_required");
	expect(f.calls).toEqual([]);
	const worker = await f.connect({ acceptTarget: () => false });
	await worker.poll();
	expect(f.rejections).toHaveLength(1);
	expect(f.execute).not.toHaveBeenCalled();
	expect(f.calls).not.toContain("ack");
});

it("只使用配对与宿主实际注册的交集，支持自定义标识且不借用原型链的函数", async () => {
	const agent = `vendor_qa-${"a".repeat(54)}`;
	const f = fixture([agent, "constructor"], agent);
	const worker = await f.connect({ drivers: { [agent]: f.execute } });
	expect(worker.ready).toEqual([agent]);
	f.job.agent = "constructor";
	await expect(worker.poll()).rejects.toThrow("unauthorized_job");
	f.job.agent = agent;
	expect(await worker.poll()).toBe(true);
	expect(f.execute).toHaveBeenCalledOnce();
	expect(f.execute.mock.calls[0]?.[0].agent).toBe(agent);
});

it("未授权格式的执行器名在配对前拒绝，远端返回非法范围时同样拒绝", async () => {
	const f = fixture(["codex", "INVALID"]);
	for (const bad of ["", "0runner", "A", "read.file", "a/b", "a".repeat(65)]) {
		await expect(f.connect({ drivers: { [bad]: f.execute } })).rejects.toThrow("drivers_required");
	}
	expect(f.calls).toEqual([]);
	await expect(f.connect({ drivers: { codex: f.execute } })).rejects.toThrow("invalid_scope");
	expect(f.calls).toEqual(["pair"]);
	expect(f.execute).not.toHaveBeenCalled();
});

it("固定文件模式缺目标或任务指向另一份文件时拒绝，通用只读模式拒绝敏感路径", async () => {
	const f = fixture();
	f.job.agent = "codex";
	renameSync(join(f.workspace, "verification.txt"), join(f.workspace, "different.txt"));
	const options = { url: "https://relay.example", workspace: f.workspace, state: f.state, codex: process.execPath };
	const probe = await createExampleDeviceWorker({ ...options, code: f.code, file: "verification.txt" });
	workers.push(probe);
	await probe.poll();
	f.job.jobId = randomUUID();
	f.job.path = "different.txt";
	await probe.poll();
	probe.close();
	f.job.jobId = randomUUID();
	f.job.path = ".env";
	writeFileSync(join(f.workspace, f.job.path), "synthetic");
	const reader = await createExampleDeviceWorker({ ...options, allowReadTasks: true });
	workers.push(reader);
	await reader.poll();
	expect(f.rejections.map((row) => JSON.parse(row).reason)).toEqual([
		"invalid_target",
		"invalid_target",
		"invalid_target",
	]);
	expect(f.calls).not.toContain("ack");
	expect(f.calls).not.toContain("start");
});

it("拒绝未获确认时不标记已处理，换租约重领并明确拒绝后不再重复", async () => {
	const f = fixture(),
		worker = await f.connect();
	f.job.path = "missing.txt";
	f.stateInfo.conflict = "reject";
	await expect(worker.poll()).rejects.toMatchObject({ status: 409 });
	expect(f.traces.some((t) => t.includes("review"))).toBe(false);
	f.stateInfo.conflict = "";
	f.job.lease = randomBytes(32).toString("base64url");
	expect(await worker.poll()).toBe(true);
	expect(f.traces.at(-1)).toContain("review");
	worker.close();
	expect(await (await f.connect()).poll()).toBe(false);
	expect(f.rejections).toHaveLength(1);
	expect(f.calls).not.toContain("ack");
});

it("ACK 后目标消失时不发启动也不撤回 ACK，换租约重领后拒绝", async () => {
	const f = fixture();
	const worker = await f.connect({
		onPhase(phase) {
			if (phase === "ack") renameSync(join(f.workspace, "verification.txt"), join(f.workspace, "moved.txt"));
		},
	});
	expect(await worker.poll()).toBe(false);
	expect(f.calls).not.toContain("start");
	expect(f.calls).not.toContain("reject");
	f.job.lease = randomBytes(32).toString("base64url");
	expect(await worker.poll()).toBe(true);
	expect(f.rejections.map((s) => JSON.parse(s).reason)).toEqual(["invalid_target"]);
	expect(f.execute).not.toHaveBeenCalled();
});

it("旧驱动收到续接引用也不能按新任务执行，新的驱动只收到原作业引用", async () => {
	const h = fixture();
	h.job.previousJobId = randomUUID();
	const old = await h.connect();
	await old.poll();
	expect(h.rejections).toHaveLength(1);
	expect(h.calls).not.toContain("ack");
	old.close();
	h.job.jobId = randomUUID();
	const worker = await h.connect({ supportsResume: true });
	await worker.poll();
	expect(h.execute).toHaveBeenCalledOnce();
	expect(h.execute.mock.calls[0]?.[0].previousJobId).toBe(h.job.previousJobId);
});

it("续接不得引用自身，租约更换后不得调换原作业", async () => {
	const h = fixture();
	const worker = await h.connect({ supportsResume: true });
	h.job.previousJobId = h.job.jobId;
	await expect(worker.poll()).rejects.toMatchObject({ kind: "unauthorized_job" });
	h.job.previousJobId = randomUUID();
	h.stateInfo.unavailable = "ack";
	await expect(worker.poll()).rejects.toMatchObject({ status: 502 });
	h.job.previousJobId = randomUUID();
	h.job.lease = randomBytes(32).toString("base64url");
	h.stateInfo.unavailable = "";
	expect(await worker.poll()).toBe(false);
	expect(h.calls).not.toContain("start");
	expect(h.execute).not.toHaveBeenCalled();
});

it.each([
	{ write: false, autoWrite: true },
	{ write: true, autoWrite: false },
])("拒绝非法配对范围 write=$write autoWrite=$autoWrite", async ({ write, autoWrite }) => {
	const f = fixture(undefined, undefined, write);
	f.stateInfo.autoWrite = autoWrite;
	await expect(f.connect()).rejects.toThrow("invalid_scope");
	expect(f.calls).toEqual(["pair"]);
});

it.each([undefined, true])("自动写入领单同时要求配对、本机选择和可写策略，配对标记 %s", async (paired) => {
	const f = fixture(undefined, undefined, true);
	f.stateInfo.autoWrite = paired;
	f.stateInfo.claim = false;
	const allowWrite = () => true;
	for (const options of [
		{ allowWrite },
		{ autoWrite: true },
		{ autoWrite: true, allowWrite, readOnly: true },
		{ autoWrite: true, allowWrite },
	]) {
		const worker = await f.connect(options);
		await worker.poll();
		worker.close();
	}
	const plain = { waitMs: 0 };
	expect(f.claims).toEqual([plain, plain, plain, paired ? { waitMs: 0, autoWrite: true } : plain]);
});

it.each(["claimed", "ack", "started"])("自动写入在 %s 时收回本机授权，后续不得执行", async (at) => {
	const f = fixture(undefined, undefined, true);
	f.stateInfo.autoWrite = true;
	f.job.write = true;
	let permitted = true;
	const worker = await f.connect({
		autoWrite: true,
		allowWrite: () => permitted,
		onPhase(phase) {
			if (phase === at) permitted = false;
		},
	});
	await worker.poll();
	expect(f.claims).toEqual([{ waitMs: 0, autoWrite: true }]);
	expect(f.calls.includes("ack")).toBe(at !== "claimed");
	expect(f.calls.includes("start")).toBe(at === "started");
	expect(f.execute).not.toHaveBeenCalled();
});

it("本机明确只读时，即使原配对可写且服务端返回写任务也拒绝开工", async () => {
	const h = fixture(undefined, undefined, true);
	h.job.write = true;
	const permit = vi.fn(() => true);
	const worker = await h.connect({ readOnly: true, allowWrite: permit });
	await worker.poll();
	expect(h.rejections.map((body) => JSON.parse(body).reason)).toEqual(["read_only"]);
	expect(permit).not.toHaveBeenCalled();
	expect(h.calls).not.toContain("start");
	expect(h.execute).not.toHaveBeenCalled();
});

it.each([false, true])("仅写配对、宿主授权和普通文件交集允许写驱动，配对 %s", async (write) => {
	const h = fixture(undefined, undefined, write);
	h.job.write = true;
	const permit = vi.fn(() => true);
	const worker = await h.connect({ allowWrite: permit });
	await worker.poll();
	expect(h.execute).toHaveBeenCalledTimes(Number(write));
	expect(h.calls.includes("start")).toBe(write);
	h.job.jobId = randomUUID();
	h.job.path = ".";
	await worker.poll();
	expect(h.execute).toHaveBeenCalledTimes(Number(write));
	if (write) expect(permit.mock.calls.length).toBeGreaterThanOrEqual(3);
	else expect(permit).not.toHaveBeenCalled();
});

it.each([false, true])("只对全新根文件叠加创建授权，三次复核，家目录模式=%s", async (homeWorkspace) => {
	const f = fixture(undefined, undefined, true);
	const workspace = homeWorkspace ? temp : f.workspace;
	Object.assign(f.job, { path: "待办 清单.txt", write: true });
	const allowCreate = vi.fn(() => true);
	const acceptTarget = vi.fn(() => true);
	const allowWrite = vi.fn(() => true);
	const worker = await f.connect({ workspace, homeWorkspace, acceptTarget, allowWrite, allowCreate });
	await worker.poll();
	for (const hook of [acceptTarget, allowWrite, allowCreate]) {
		expect(hook).toHaveBeenCalledTimes(3);
		expect(hook).toHaveBeenCalledWith(f.job, { workspace });
	}
	expect(f.execute).toHaveBeenCalledOnce();
	// 现有文件仍走编辑授权，不能把编辑改成新建。
	Object.assign(f.job, { path: homeWorkspace ? "work/verification.txt" : "verification.txt", jobId: randomUUID() });
	await worker.poll();
	expect(allowCreate).toHaveBeenCalledTimes(3);
	expect(f.execute).toHaveBeenCalledTimes(2);
});

it("新建不能绕过配对、本机只读、路径、编辑或新建授权", async () => {
	const f = fixture(undefined, undefined, true);
	for (const options of [
		{ allowCreate: undefined },
		{ allowCreate: () => false },
		{ allowWrite: undefined },
		{ allowWrite: () => false },
		{ acceptTarget: () => false },
		{ readOnly: true },
	]) {
		Object.assign(f.job, { write: true, path: "new.txt", jobId: randomUUID() });
		const worker = await f.connect({ allowCreate: () => true, allowWrite: () => true, ...options });
		await worker.poll();
		worker.close();
	}
	expect(f.rejections).toHaveLength(6);
	expect(f.calls).not.toContain("ack");
	expect(f.execute).not.toHaveBeenCalled();
});

it("只读配对不能授权新建", async () => {
	const f = fixture();
	Object.assign(f.job, { path: "new.txt", write: true });
	const worker = await f.connect({ allowWrite: () => true, allowCreate: () => true });
	await worker.poll();
	expect(f.calls).toContain("reject");
	expect(f.execute).not.toHaveBeenCalled();
});

it("新建拒绝非根文件名、链接、规划和续接，不能改变只读或查找的语义", async () => {
	const f = fixture(undefined, undefined, true);
	mkdirSync(join(f.workspace, "child"));
	symlinkSync("absent.txt", join(f.workspace, "dangling"));
	const allowCreate = vi.fn(() => true);
	const worker = await f.connect({
		supportsResume: true,
		allowWrite: () => true,
		allowCreate,
		locate: () => true,
		planner: f.execute,
	});
	f.stateInfo.lookup = "new.txt";
	const invalid = [
		"",
		".",
		"..",
		".env",
		"./new.txt",
		"../new.txt",
		"child/new.txt",
		"a\\b",
		"a:b",
		"x\u001fy",
		"x\u0085y",
		"dangling",
		"child",
	];
	for (const change of [
		...invalid.map((path) => ({ path })),
		{ write: false },
		{ plan: true },
		{ previousJobId: randomUUID() },
	]) {
		Object.assign(
			f.job,
			{ path: "new.txt", write: true, plan: undefined, previousJobId: undefined, jobId: randomUUID() },
			change,
		);
		await worker.poll();
	}
	expect(f.matches).toEqual([false]);
	expect(allowCreate).not.toHaveBeenCalled();
	expect(f.rejections).toHaveLength(invalid.length + 3);
	expect(f.calls).not.toContain("ack");
	expect(f.execute).not.toHaveBeenCalled();
});

it.each(["ack", "started"])("在 %s 后出现同名文件，禁止退回普通编辑", async (at) => {
	const f = fixture(undefined, undefined, true);
	Object.assign(f.job, { path: "new.txt", write: true });
	const file = join(f.workspace, "new.txt");
	const worker = await f.connect({
		allowWrite: () => true,
		allowCreate: () => true,
		onPhase(phase) {
			if (phase === at) writeFileSync(file, "other", { flag: "wx" });
		},
	});
	await worker.poll();
	expect(f.calls.includes("start")).toBe(at === "started");
	expect(f.execute).not.toHaveBeenCalled();
	expect(readFileSync(file, "utf8")).toBe("other");
});

it.each([
	{ first: "新建", next: "编辑" },
	{ first: "编辑", next: "新建" },
	{ first: "新建", next: "新建" },
	{ first: "编辑", next: "编辑" },
])("ACK 后重启换租约，首次为 $first，重领时为 $next，仅允许原写入方式", async ({ first, next }) => {
	const f = fixture(undefined, undefined, true);
	const name = first === "新建" ? "new.txt" : "verification.txt";
	const path = join(f.workspace, name);
	Object.assign(f.job, { path: name, write: true, objective: "写入指定文件" });
	const options = { allowWrite: () => true, allowCreate: vi.fn(() => true) };
	const original = await f.connect({
		...options,
		onPhase(phase) {
			if (phase === "ack") throw new Error("disconnect");
		},
	});
	await expect(original.poll()).rejects.toThrow("disconnect");
	original.close();
	expect(f.calls).not.toContain("start");
	if (first !== next) {
		if (next === "编辑") writeFileSync(path, "other", { flag: "wx" });
		else renameSync(path, join(f.workspace, "moved.txt"));
	}
	const retryAt = f.calls.length;
	f.job.lease = randomBytes(32).toString("base64url");
	options.allowCreate.mockClear();
	const resumed = await f.connect(options);
	await resumed.poll();
	if (first !== next) {
		expect(f.rejections.map((body) => JSON.parse(body))).toEqual([
			expect.objectContaining({ jobId: f.job.jobId, lease: f.job.lease }),
		]);
		expect(f.calls.slice(retryAt)).not.toContain("ack");
		expect(f.calls).not.toContain("start");
		expect(f.execute).not.toHaveBeenCalled();
		return;
	}
	expect(f.rejections).toEqual([]);
	expect(f.calls.slice(retryAt)).toContain("ack");
	expect(f.calls.filter((call) => call === "start")).toHaveLength(1);
	expect(options.allowCreate).toHaveBeenCalledTimes(first === "新建" ? 3 : 0);
	expect(f.execute).toHaveBeenCalledOnce();
	expect(f.execute.mock.calls[0]?.[0]).toEqual(f.job);
});

it("应用连接不依赖目录和执行器，后续绑定保持设备身份和目录指纹", async () => {
	const f = fixture();
	const options = { url: "https://relay.example", state: f.state };
	const app = await connectDeviceApplication({ ...options, code: f.code });
	expect(app.deviceId).toBe(f.job.deviceId);
	await app.idleHeartbeat();
	expect(f.ready).toEqual([[]]);
	expect(await app.exchange({ v: 1 })).toEqual({ v: 1 });
	expect(f.calls).toEqual(["pair", "heartbeat", "exchange"]);
	app.close();
	const worker = await f.connect({ code: undefined });
	expect(worker.deviceId).toBe(app.deviceId);
	worker.close();
	const again = await connectDeviceApplication(options);
	expect(again.deviceId).toBe(app.deviceId);
	again.close();
	const other = join(temp, "other");
	mkdirSync(other);
	await expect(f.connect({ workspace: other })).rejects.toMatchObject({ kind: "pairing_scope_changed" });
});

it("登录失效发送空心跳，不探测或领取，恢复后才重新领取", async () => {
	const f = fixture();
	f.stateInfo.claim = false;
	let ready = false;
	const worker = await f.connect({ isReady: async () => ready, locate: () => true });
	await worker.poll();
	expect(f.calls).toEqual(["pair", "heartbeat"]);
	expect(worker.ready).toEqual([]);
	ready = true;
	await worker.poll();
	expect(f.calls.at(-1)).toBe("claim");
	expect(worker.ready).toEqual(["qoder"]);
});
