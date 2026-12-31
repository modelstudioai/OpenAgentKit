import { lstatSync, type Stats } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeviceAgent } from "../agent.js";
import { type Entry, Journal, type Pending } from "./journal.js";
import {
	type DeviceAgent,
	type DeviceAssignment,
	type DeviceRef,
	type DeviceResult,
	type Driver,
	ensure,
	type Identity,
	identity,
	post,
	text,
	WorkerError,
	workerOrigin,
} from "./protocol.js";

export type WorkerPhase =
	| "claimed"
	| "ack"
	| "started"
	| "result"
	| "before-submit"
	| "after-submit"
	| "settled"
	| "review";
export interface WorkerEvent {
	jobId: string;
	agent: DeviceAgent;
	status?: DeviceResult["status"];
}
export type WorkerApplication = (
	connection: Readonly<{
		deviceId: string;
		signal: AbortSignal;
		exchange: (input: unknown) => Promise<unknown>;
	}>,
) => Promise<void>;
export interface DeviceWorkerOptions {
	/** 仅限本机受信宿主，可选独立通道。与领单循环并行，不暴露设备令牌。 */
	application?: WorkerApplication;
	/** 明确收紧本次配对的写入范围。只有支持此能力的宿主可以设置。 */
	readOnly?: boolean;
	/** 每次空闲领单前复核已注册的执行器。失效时继续对账，停止新领取和路径探测。 */
	isReady?: (agent: DeviceAgent) => Promise<boolean>;
	url: string;
	state: string;
	workspace: string;
	/** 仅限显式绑定真实家目录且提供 acceptTarget 的宿主。驱动须独立隔离账本与私有目录。 */
	homeWorkspace?: boolean;
	/** 仅在配对同时允许自动写入且本机提供 allowWrite 时，申请在领取时批准该作业。 */
	autoWrite?: boolean;
	code?: string;
	/** 宿主显式注册已就绪的驱动，只执行配对范围内与任务同名的驱动。 */
	drivers: Partial<Record<DeviceAgent, Driver>>;
	/** 隔离规划只允许无工具、无文件、无原生续接的驱动，同样受 acceptTarget 限制。 */
	planner?: Driver;
	/** 仅可收紧允许范围。ACK 前、开工前及执行前重复调用，不得读取正文或产生副作用。 */
	acceptTarget?: (job: Readonly<DeviceAssignment>, context: { workspace: string }) => boolean;
	/** 仅当所有注入的驱动均能核验并恢复指定原任务时开启。 */
	supportsResume?: boolean;
	/** 默认只读。写入须同时通过配对、Kit 本轮批准和本地授权，默认仅允许修改已有普通文件。 */
	allowWrite?: (job: Readonly<DeviceAssignment>, context: { workspace: string }) => boolean;
	/** 仅允许在工作区根目录新建一个文件。还须通过 allowWrite，驱动必须独占创建，禁止覆盖。 */
	allowCreate?: (job: Readonly<DeviceAssignment>, context: { workspace: string }) => boolean;
	/** 可选。仅对服务端绑定的相对路径提示进行本机存在性核对，不传文件内容。 */
	locate?: (path: string) => boolean;
	waitMs?: number;
	heartbeatMs?: number;
	timeoutMs?: number;
	onPhase?: (phase: WorkerPhase, info: WorkerEvent) => void | Promise<void>;
}

const jobIdPattern = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
function validateIdentity(value: unknown, device: Identity, ready: DeviceAgent[]): asserts value is DeviceAssignment {
	const job = value as DeviceAssignment;
	ensure(
		text(job?.jobId) &&
			jobIdPattern.test(job.jobId) &&
			(job.previousJobId === undefined ||
				(text(job.previousJobId) && jobIdPattern.test(job.previousJobId) && job.previousJobId !== job.jobId)) &&
			text(job.lease) &&
			/^[A-Za-z0-9_-]{43}$/.test(job.lease) &&
			job.deviceId === device.deviceId &&
			job.project === device.scope.project &&
			isDeviceAgent(job.agent) &&
			ready.includes(job.agent) &&
			typeof job.write === "boolean" &&
			typeof job.objective === "string" &&
			job.objective.length > 0 &&
			job.objective.length <= 24000 &&
			Number.isSafeInteger(job.expiresAt) &&
			job.expiresAt > Date.now(),
		"unauthorized_job",
	);
}

function inspectTarget(path: string) {
	try {
		return lstatSync(path, { throwIfNoEntry: false });
	} catch (error) {
		if (
			["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM", "ENAMETOOLONG"].includes(
				(error as NodeJS.ErrnoException).code ?? "",
			)
		)
			return;
		throw error;
	}
}

function isAllowedEntry(part: string, info: Stats) {
	return info.isDirectory() ? !part.startsWith(".") : info.isFile() && info.nlink === 1;
}

// 只检查当前工作区内的路径元数据。开工许可签发前不读取文件正文，也不启动本机进程。
function targetInfo({ workspace, privateState }: Journal, path: string) {
	let target = workspace;
	let info: Stats | undefined;
	for (const part of path.split("/")) {
		if (!part || part === "." || part === "..") return;
		target = join(target, part);
		// 逐层核对账本路径和目录身份，覆盖大小写、规范化名称和移动后的同一目录。
		if (privateState && target === privateState.dir) return;
		info = inspectTarget(target);
		if (!info || !isAllowedEntry(part, info)) return;
		if (privateState && info.dev === privateState.dev && info.ino === privateState.ino) return;
	}
	return info;
}

// 仅认可末级名称确实不存在。不能将链接、权限不足或路径检查失败当作可新建。
function missingRootFile({ workspace, privateState }: Journal, path: unknown) {
	if (!text(path, 2048) || path.startsWith(".") || path.trim() !== path || /[\\/:\p{Cc}]/u.test(path)) return false;
	const target = join(workspace, path);
	// 账本迁移后，同一空出位置可能有大小写或规范化别名。原目录身份失效时停止新建。
	if (privateState) {
		if (target === privateState.dir) return false;
		const state = inspectTarget(privateState.dir);
		if (!state?.isDirectory() || state.dev !== privateState.dev || state.ino !== privateState.ino) return false;
	}
	try {
		lstatSync(target);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT";
	}
}

function validTarget(
	job: DeviceAssignment,
	journal: Journal,
	accept?: DeviceWorkerOptions["acceptTarget"],
	creating = false,
) {
	const path = job.path === undefined ? "." : job.path;
	if (!text(path, 2048) || /[\\:]/.test(path)) return false;
	if (creating) {
		if (!missingRootFile(journal, path)) return false;
	} else if (path !== "." && !targetInfo(journal, path.replace(/^\.\//, ""))) return false;
	return !accept || accept(Object.freeze({ ...job }), { workspace: journal.workspace }) === true;
}

function checkedResult(result: DeviceResult, device: Identity, entry: Entry): DeviceResult {
	if (
		["done", "cancelled", "failed", "unknown"].includes(result?.status) &&
		typeof result.text === "string" &&
		result.text.trim() &&
		result.text.length <= 24000 &&
		!result.text.includes(device.token) &&
		!result.text.includes(entry.lease)
	) {
		return { status: result.status, text: result.text };
	}
	return { status: "failed", text: "本机结果无效或包含受保护的信息。" };
}

function transient(error: unknown) {
	return (
		error instanceof WorkerError &&
		(error.kind === "connection_lost" || [409, 429].includes(error.status ?? 0) || (error.status ?? 0) >= 500)
	);
}

async function watchLease(
	signal: AbortSignal,
	interval: number,
	cancel: AbortController,
	heartbeat: () => Promise<boolean>,
) {
	while (!signal.aborted) {
		await sleep(interval, undefined, { signal }).catch(() => {});
		if (signal.aborted) break;
		try {
			if (await heartbeat()) cancel.abort();
		} catch (error) {
			// 暂时断线保留原作业。主动撤权、冲突或权限不可核实则通知执行器停止。
			if (!transient(error) || (error instanceof WorkerError && error.status === 409)) cancel.abort();
		}
	}
}

export async function createDeviceWorker(options: DeviceWorkerOptions) {
	const origin = workerOrigin(options.url);
	const {
		allowWrite,
		allowCreate,
		locate,
		waitMs = 5000,
		heartbeatMs = 10000,
		timeoutMs = 900000,
		onPhase,
		acceptTarget,
	} = options;
	const drivers = { ...options.drivers };
	const supportsResume = options.supportsResume === true;
	ensure(
		Object.keys(drivers).length > 0 &&
			Object.entries(drivers).every(([name, driver]) => isDeviceAgent(name) && typeof driver === "function"),
		"drivers_required",
	);
	ensure(
		Number.isInteger(heartbeatMs) &&
			heartbeatMs >= 10 &&
			heartbeatMs <= 30000 &&
			Number.isInteger(waitMs) &&
			waitMs >= 0 &&
			waitMs <= 15000 &&
			Number.isInteger(timeoutMs) &&
			timeoutMs > 0 &&
			timeoutMs <= 900000,
		"invalid_timing",
	);
	ensure(text(options.workspace, 4096), "unsafe_workspace");
	const homeWorkspace = options.homeWorkspace === true;
	ensure(!homeWorkspace || typeof acceptTarget === "function", "unsafe_workspace");
	const journal = new Journal(options.workspace, options.state, homeWorkspace);
	const stopped = new AbortController();
	let device: Identity;
	let ready: DeviceAgent[];
	try {
		const previous = journal.load(origin);
		if (previous) {
			ensure(!options.code, "already_paired");
			device = previous;
		} else {
			ensure(text(options.code), "pairing_required");
			const info = await post(origin, "pair", { code: options.code }, stopped.signal);
			identity(info);
			journal.save(origin, info);
			device = info;
		}
		ready = device.scope.agents.filter(
			(agent) => Object.hasOwn(drivers, agent) && typeof drivers[agent] === "function",
		);
	} catch (error) {
		journal.close();
		throw error;
	}

	const registered = [...ready];
	const request = (route: Exclude<Parameters<typeof post>[1], "pair">, body: unknown, signal: AbortSignal) =>
		post(origin, route, body, signal, device.token);
	const retryMs = Math.max(1000, heartbeatMs);
	let staging: string | undefined;
	let outboxWake = new AbortController();
	function wakeOutbox() {
		outboxWake.abort();
		outboxWake = new AbortController();
	}
	const notify = (phase: WorkerPhase, entry: Entry, status?: DeviceResult["status"]) =>
		onPhase?.(phase, { jobId: entry.jobId, agent: entry.agent, ...(status && { status }) });
	let match: { id: string; found: boolean } | undefined;
	let planningSupported = false;
	let lastHeartbeatAt: number | undefined;
	async function heartbeat(signal: AbortSignal, ref?: DeviceRef) {
		const reply = (await request(
			"heartbeat",
			{
				ready,
				ref,
				...(options.readOnly && { readOnly: true }),
				...(!ref && ready.length > 0 && locate && { lookup: true, match }),
			},
			signal,
		)) as { cancelled: boolean; supportsPlanning?: boolean; lookup?: { id: string; path: string } };
		if (!ref) planningSupported = reply?.supportsPlanning === true;
		if (!ref && ready.length && locate) {
			match = undefined;
			const query = reply?.lookup;
			if (query && text(query.id, 80) && text(query.path, 1024) && !/[\\:]/.test(query.path)) {
				const path = query.path.replace(/^\.\//, "");
				match = { id: query.id, found: !!targetInfo(journal, path) && locate(path) === true };
			}
		}
		ensure(typeof reply?.cancelled === "boolean", "invalid_heartbeat");
		lastHeartbeatAt = Date.now();
		return reply.cancelled;
	}
	async function submit(value: Pending, signal: AbortSignal) {
		const { jobId, lease, status, text: content } = value;
		await notify("before-submit", value, status);
		const ack = (await request("result", { jobId, lease, status, text: content }, signal)) as {
			receipt: string;
			settled: boolean;
			state: string;
		};
		ensure(text(ack?.receipt) && text(ack.state) && typeof ack.settled === "boolean", "invalid_receipt");
		await notify("after-submit", value, status);
		signal.throwIfAborted();
		if (!ack.settled) return false;
		journal.settle(jobId, ack.receipt);
		await notify("settled", value, status);
		return true;
	}
	async function deliver(value: Pending, signal: AbortSignal) {
		try {
			const settled = await submit(value, signal);
			if (!settled) journal.defer(value.jobId, Date.now() + retryMs);
			return settled;
		} catch (error) {
			if (!(error instanceof WorkerError && error.status === 409)) {
				if (!signal.aborted && transient(error)) journal.defer(value.jobId, Date.now() + retryMs);
				throw error;
			}
			// 服务端拒绝结果时保留原文供本机核对，不能更换身份或改写结果重试。
			journal.mark(value.jobId, "review");
			await notify("review", value, value.status);
			return false;
		}
	}
	async function work(
		job: DeviceAssignment,
		ref: DeviceRef,
		signal: AbortSignal,
		creating: boolean,
	): Promise<DeviceResult> {
		const cancel = new AbortController();
		const complete = new AbortController();
		const deadline = AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, job.expiresAt - Date.now())));
		const running = AbortSignal.any([signal, cancel.signal, deadline]);
		const beatSignal = AbortSignal.any([running, complete.signal]);
		const monitor = watchLease(beatSignal, heartbeatMs, cancel, () => heartbeat(beatSignal, ref));
		try {
			const driver = job.plan ? options.planner : drivers[job.agent];
			ensure(driver, "no_driver");
			journal.verifyWorkspace();
			validateIdentity(job, device, ready);
			ensure(eligible(job, creating), "invalid_target");
			running.throwIfAborted();
			const result = await driver(Object.freeze({ ...job }), { workspace: journal.workspace, signal: running });
			running.throwIfAborted();
			return checkedResult(result, device, job);
		} catch {
			if (cancel.signal.aborted) return { status: "cancelled", text: "本次任务已取消。" };
			return { status: "unknown", text: "本机任务未能确认执行结果，请核对。" };
		} finally {
			complete.abort();
			await monitor;
		}
	}
	async function start(entry: Entry, signal: AbortSignal) {
		const { jobId, lease } = entry;
		journal.reserve(entry);
		try {
			const start = (await request("start", { jobId, lease }, signal)) as { ok: boolean };
			ensure(start?.ok === true, "unconfirmed_start");
		} catch (error) {
			if (error instanceof WorkerError && error.status === 409) {
				journal.mark(jobId, "review");
				await notify("review", entry);
			}
			throw error;
		}
		journal.mark(jobId, "started");
		await notify("started", entry);
	}
	async function stage(entry: Entry, result: DeviceResult, signal: AbortSignal, continuous: boolean) {
		// 结果落盘后才通知宿主。阶段回调返回前，对账循环不能越过这一断点。
		staging = entry.jobId;
		try {
			journal.stage(entry.jobId, result);
			await notify("result", entry, result.status);
			signal.throwIfAborted();
		} finally {
			staging = undefined;
		}
		if (!continuous) return deliver({ ...entry, ...result }, signal);
		wakeOutbox();
		return true;
	}
	async function claim(signal: AbortSignal, continuous: boolean) {
		journal.verifyWorkspace();
		if (options.isReady) {
			const probe = options.isReady;
			const live = await Promise.all(
				registered.map(async (agent) => {
					try {
						return await probe(agent);
					} catch {
						return false;
					}
				}),
			);
			ready = registered.filter((_, index) => live[index]);
			if (!ready.length) match = undefined;
			signal.throwIfAborted();
		}
		await heartbeat(signal);
		if (!ready.length) return false;
		const job = await request(
			"claim",
			{
				waitMs,
				...(supportsResume && { supportsResume }),
				...(device.scope.write &&
					device.scope.autoWrite === true &&
					options.autoWrite === true &&
					!options.readOnly &&
					typeof allowWrite === "function" && { autoWrite: true }),
				...(options.planner && planningSupported && { supportsPlanning: true }),
			},
			signal,
		);
		if (job === null) return false;
		validateIdentity(job, device, ready);
		return handle(job, signal, continuous);
	}
	function eligible(job: DeviceAssignment, creating: boolean) {
		if (job.plan !== undefined) {
			return (
				job.plan === true &&
				!!options.planner &&
				!job.write &&
				job.previousJobId === undefined &&
				job.path === undefined &&
				validTarget(job, journal, acceptTarget)
			);
		}
		if (job.previousJobId && !supportsResume) return false;
		if (!validTarget(job, journal, acceptTarget, creating)) return false;
		if (!job.write) return true;
		const path = job.path?.replace(/^\.\//, "");
		return !!(
			!options.readOnly &&
			device.scope.write &&
			path &&
			(creating || targetInfo(journal, path)?.isFile()) &&
			allowWrite?.(Object.freeze({ ...job }), { workspace: journal.workspace }) === true &&
			(!creating || allowCreate?.(Object.freeze({ ...job }), { workspace: journal.workspace }) === true)
		);
	}
	function isCreateCandidate(job: DeviceAssignment) {
		if (!job.write || !device.scope.write || options.readOnly || job.plan !== undefined || job.previousJobId)
			return false;
		if (typeof allowWrite !== "function" || typeof allowCreate !== "function") return false;
		journal.verifyWorkspace();
		return missingRootFile(journal, job.path);
	}
	async function handle(job: DeviceAssignment, signal: AbortSignal, continuous: boolean) {
		const { jobId, lease, agent } = job;
		const ref = { jobId, lease },
			entry = { ...ref, agent };
		// 首次领单绑定写入方式，重启换租约也不能切换。
		const creating = isCreateCandidate(job);
		const decision = journal.claim(job, creating);
		if (decision === "blocked") {
			await notify("review", entry);
			return false;
		}
		await notify("claimed", entry);
		signal.throwIfAborted();
		journal.verifyWorkspace();
		validateIdentity(job, device, ready);
		if (decision === "reject" || !eligible(job, creating)) {
			const reason = job.write ? "read_only" : "invalid_target";
			const rejected = (await request("reject", { ...ref, reason }, signal)) as { ok: boolean };
			ensure(rejected?.ok === true, "invalid_rejection");
			journal.mark(jobId, "review");
			await notify("review", entry);
			return true;
		}
		const ack = (await request("ack", ref, signal)) as { ok: boolean };
		ensure(ack?.ok === true, "invalid_ack");
		await notify("ack", entry);
		signal.throwIfAborted();
		if (await heartbeat(signal, ref)) return false;
		journal.verifyWorkspace();
		validateIdentity(job, device, ready);
		// ACK 后不能再 reject。若目标在此时失效，不申请许可，等待预启动租约过期后重新领单核对。
		if (!eligible(job, creating)) return false;
		signal.throwIfAborted();
		await start(entry, signal);
		signal.throwIfAborted();
		const result = (await heartbeat(signal, ref))
			? { status: "cancelled" as const, text: "任务已取消，未执行。" }
			: await work(job, ref, signal, creating);
		return stage(entry, result, signal, continuous);
	}
	let active = false;
	let closed = false;
	function exclusive<T>(signal: AbortSignal, task: (running: AbortSignal) => Promise<T>) {
		ensure(!active && !closed, "worker_busy_or_closed");
		active = true;
		return task(AbortSignal.any([signal, stopped.signal])).finally(() => {
			active = false;
			if (closed) journal.close();
		});
	}
	let lastWasRetry = false;
	function poll(signal: AbortSignal = stopped.signal) {
		return exclusive(signal, async (running) => {
			// 单步模式优先恢复原结果，连续调用时至少每两步给一次心跳和领单机会。
			journal.recover();
			const value = !lastWasRetry && journal.pending();
			lastWasRetry = Boolean(value);
			return value ? deliver(value, running) : claim(running, false);
		});
	}
	async function receive(signal: AbortSignal) {
		// 上次开工许可响应丢失，只允许申报未知结果。
		journal.recover();
		return claim(signal, true);
	}
	async function loop(
		running: AbortSignal,
		step: (signal: AbortSignal) => Promise<boolean>,
		idleSignal = () => running,
	) {
		while (!running.aborted) {
			const wait = idleSignal();
			try {
				if (await step(running)) continue;
			} catch (error) {
				if (!running.aborted && !transient(error)) throw error;
			}
			await sleep(Math.min(heartbeatMs, 1000), undefined, { signal: wait }).catch(() => {});
		}
	}
	async function run(signal: AbortSignal = stopped.signal) {
		return exclusive(signal, async (running) => {
			// 常驻时只允许一条串行执行链。结果重交独立推进，不受长轮询或执行器耗时影响。
			journal.recover();
			const stop = new AbortController();
			const shared = AbortSignal.any([running, stop.signal]);
			let finalCursor: number | undefined;
			const nextReport = () => {
				if (finalCursor === undefined) return journal.pending(staging);
				const next = journal.finalPending(finalCursor);
				// 提交前就越过该笔。再次延期或断网时保留原证据，收尾期间不回头重试。
				if (next) finalCursor = next.cursor;
				else stop.abort();
				return next;
			};
			const reconcile = async (signal: AbortSignal) => {
				const value = nextReport();
				if (!value) return false;
				await deliver(value, signal);
				return true;
			};
			const reports = loop(shared, reconcile, () => AbortSignal.any([shared, outboxWake.signal]));
			const intake = loop(shared, receive).catch(async (error: unknown) => {
				// 撤权使领单凭据失效，原租约仍可对账。仅给已落盘结果一次有界收尾机会，外部停止仍立即生效。
				if (error instanceof WorkerError && error.status === 401 && !shared.aborted) {
					finalCursor = 0;
					journal.recover();
					wakeOutbox();
					const timeout = setTimeout(() => stop.abort(), 10000);
					try {
						await reports;
					} finally {
						clearTimeout(timeout);
					}
					if (running.aborted) return;
				}
				throw error;
			});
			const tasks = [reports, intake];
			if (options.application) {
				const application = options.application;
				const connection = Object.freeze({
					deviceId: device.deviceId,
					signal: shared,
					exchange: (input: unknown) => request("exchange", { input }, shared),
				});
				// 应用不可用时保持普通设备执行与结果交付。应用自行处理其消息恢复，SDK 不自动重发。
				tasks.push(
					Promise.resolve()
						.then(() => application(connection))
						.catch(() => undefined),
				);
			}
			try {
				await Promise.all(tasks);
			} finally {
				stop.abort();
				await Promise.allSettled(tasks);
			}
		});
	}
	function close() {
		if (closed) return;
		closed = true;
		stopped.abort();
		if (!active) journal.close();
	}
	return {
		deviceId: device.deviceId,
		scope: structuredClone(device.scope),
		get ready() {
			return [...ready];
		},
		/** 本实例最近一次收到有效心跳响应的本机时间。配对、启动和失败重试均不刷新。 */
		get lastHeartbeatAt() {
			return lastHeartbeatAt;
		},
		poll,
		run,
		close,
	};
}
