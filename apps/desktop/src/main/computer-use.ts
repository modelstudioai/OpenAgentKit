import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createLocalTools, type LocalToolsOptions, runFreefallDesktopTask } from "@openagentkit/local-tools";
import {
	ComputerUseAuthorizationSchema,
	type ComputerUseCallIdentity,
	ComputerUseRecipientProofSchema,
	type ComputerUseTask,
	ComputerUseTaskSchema,
	computerUseTaskParameters,
	PROTOCOL_VERSION,
	PROTOCOL_VERSION_HEADER,
} from "@openagentkit/sdk/protocol";
import {
	type ComputerUseRelease,
	type ComputerUseRuntime,
	installComputerUse,
	validComputerUseRelease,
} from "./computer-use-install.ts";
import type { HangzhouWeather } from "./hangzhou-weather.ts";

const exec = promisify(execFile);
const maxRequestBytes = 1024 * 1024 - 1024;
const taskModel = "qwen3.8-flash";
type Context = Parameters<NonNullable<LocalToolsOptions["computerUse"]>["run"]>[1];
type Runtime = Awaited<ReturnType<typeof createLocalTools>>;
type AuthenticatedFetch = (path: string, init: RequestInit) => Promise<Response>;

function openPort(server: ReturnType<typeof createServer>) {
	return new Promise<number>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.removeListener("error", reject);
			const address = server.address();
			if (address && typeof address !== "string") resolve(address.port);
			else reject(new Error("本机端口不可用"));
		});
	});
}

const requestHeaders = { "Content-Type": "application/json", [PROTOCOL_VERSION_HEADER]: PROTOCOL_VERSION };

function callIdentity({ request_event_id, call_id, session_thread_id }: Context["call"]): ComputerUseCallIdentity {
	return { request_event_id, call_id, session_thread_id };
}

function authorizationPath(scope: Context) {
	return `/api/kit/sessions/${encodeURIComponent(scope.sessionId)}/local-tools/computer-use/authorization`;
}

async function createPlannerRelay(
	fetchForMember: AuthenticatedFetch,
	scope: Context,
	authorization: string,
	signal: AbortSignal,
) {
	const key = randomBytes(32).toString("hex");
	const server = createServer(async (req, res) => {
		if (
			req.headers.host !== `127.0.0.1:${req.socket.localPort}` ||
			req.headers.authorization !== `Bearer ${key}` ||
			req.method !== "POST" ||
			req.url !== "/v1/chat/completions"
		) {
			res.writeHead(403).end();
			return;
		}
		const controller = new AbortController();
		res.once("close", () => controller.abort());
		const taskSignal = AbortSignal.any([signal, controller.signal]);
		try {
			const payload = await readPlannerPayload(req);
			if (!payload) {
				res.writeHead(413).end();
				return;
			}
			taskSignal.throwIfAborted();
			const body = {
				call: callIdentity(scope.call),
				authorization,
				completion: JSON.parse(payload),
			};
			const reply = await fetchForMember(
				`/api/kit/sessions/${encodeURIComponent(scope.sessionId)}/local-tools/computer-use/chat/completions`,
				{
					method: "POST",
					body: JSON.stringify(body),
					signal: taskSignal,
					headers: requestHeaders,
				},
			);
			if (!reply.ok || !reply.body) {
				await reply.body?.cancel();
				res.writeHead(reply.ok ? 502 : reply.status).end();
				return;
			}
			res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
			await pipeline(Readable.fromWeb(reply.body as import("node:stream/web").ReadableStream), res, {
				signal: taskSignal,
			});
		} catch {
			if (!res.headersSent) res.writeHead(502);
			res.end();
		}
	});
	const port = await openPort(server);
	return {
		key,
		url: `http://127.0.0.1:${port}/v1`,
		close() {
			server.close();
			server.closeAllConnections();
		},
	};
}

async function readPlannerPayload(req: IncomingMessage): Promise<string | undefined> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of req.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		if (size > maxRequestBytes) return undefined;
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

function ready(child: ChildProcess, predicate: (line: string) => boolean, signal: AbortSignal) {
	const wait = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
	return new Promise<void>((resolve, reject) => {
		let pending = "";
		const stop = () => done(new Error("Computer Use 组件启动失败"));
		const output = (bytes: Buffer) => {
			pending = (pending + bytes.toString("utf8")).slice(-16384);
			for (const line of pending.split("\n").slice(0, -1)) {
				if (predicate(line)) return done();
			}
			pending = pending.split("\n").at(-1) || "";
		};
		function done(error?: Error) {
			child.stdout?.removeListener("data", output);
			child.removeListener("exit", stop);
			child.removeListener("error", stop);
			wait.removeEventListener("abort", stop);
			child.stdout?.resume();
			if (error) reject(error);
			else resolve();
		}
		child.stdout?.on("data", output);
		child.once("error", stop);
		child.once("exit", stop);
		wait.addEventListener("abort", stop, { once: true });
		if (wait.aborted || child.exitCode !== null) stop();
	});
}

function stopProcess(child: ChildProcess | undefined) {
	if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
	child.kill("SIGTERM");
	const timer = setTimeout(() => child.kill("SIGKILL"), 1200);
	timer.unref();
	child.once("exit", () => clearTimeout(timer));
}

class ComputerUseReadbackError extends Error {}

function runSelfChatCommand(
	client: string,
	display: string,
	command: "kit-probe-self" | "kit-send-self" | "kit-verify-weather-self",
	action: {
		action: "send_dingtalk_self";
		recipient: string;
		message: string;
		recipient_proof?: string;
		weather_date_label?: string;
		verify_only?: true;
	},
	signal: AbortSignal,
) {
	signal.throwIfAborted();
	return new Promise<string>((resolve, reject) => {
		const child = execFile(
			client,
			[command, "--display-id", display],
			{ signal, timeout: 10_000 },
			(error, stdout, stderr) => {
				if (!error) return resolve(stdout.trim());
				const reason =
					command === "kit-verify-weather-self" &&
					[
						["approved self-chat not found on selected display", "同屏本人私聊已经切换或关闭"],
						["approved self-chat is not focused on the selected display", "钉钉未切换到所选屏幕的本人私聊"],
						["self-chat differs from approved recipient", "当前收件人与批准的私聊不同"],
						["no matching forecast; verification-only task cannot send", "未在本人私聊回读到同日杭州预报"],
					].find(([reason]) => stderr.trim() === `freefall-client: ${reason}`);
				reject(new ComputerUseReadbackError(reason ? reason[1] : "钉钉本人私聊或发送结果无法核实"));
			},
		);
		child.stdin?.on("error", () => {});
		child.stdin?.end(JSON.stringify(action));
	});
}

interface ComputerUseOptions {
	cache: string;
	serverOrigin: string;
	release?: ComputerUseRelease;
	developmentRoot?: string;
	hasDisplay: (id: string) => boolean;
	readHangzhouWeather?: (display: string, signal: AbortSignal) => Promise<HangzhouWeather>;
	chooseDisplay: () => Promise<string | undefined>;
	confirmTask: (task: ComputerUseTask, display: string, signal: AbortSignal) => Promise<boolean>;
	fetchForMember: AuthenticatedFetch;
}

export class ComputerUse {
	private generation?: AbortController;
	private runtime?: Runtime;

	constructor(private readonly options: ComputerUseOptions) {}

	supported() {
		return (
			process.platform === "darwin" &&
			process.arch === "arm64" &&
			(Boolean(this.options.developmentRoot) || validComputerUseRelease(this.options.release))
		);
	}

	private async approve(
		task: ComputerUseTask,
		display: string,
		scope: Context,
		signal: AbortSignal,
		recipientProof?: string,
	) {
		const path = authorizationPath(scope);
		const input = { call: callIdentity(scope.call), task, recipient_proof: recipientProof };
		const request = async (body: object) => {
			const response = await this.options.fetchForMember(path, {
				method: "POST",
				body: JSON.stringify(body),
				headers: requestHeaders,
				signal,
			});
			if (!response.ok) throw new Error("任务授权失败");
			return ((await response.json()) as { data?: { token?: string; confirm_token?: string; expires_at?: string } })
				.data;
		};
		const plan = await request(input);
		if (!plan?.confirm_token) throw new Error("任务确认计划不可用");
		signal.throwIfAborted();
		if (!(await this.options.confirmTask(task, display, signal))) return undefined;
		signal.throwIfAborted();
		const grant = await request({ ...input, confirm_token: plan.confirm_token });
		const token = ComputerUseAuthorizationSchema.parse(grant?.token);
		const remaining = Date.parse(grant?.expires_at ?? "") - Date.now();
		if (!Number.isFinite(remaining) || remaining <= 0) throw new Error("任务授权已过期");
		return { token, signal: AbortSignal.any([signal, AbortSignal.timeout(Math.min(remaining, 150_000))]) };
	}

	private async commit(
		task: ComputerUseTask,
		scope: Context,
		token: string,
		signal: AbortSignal,
		recipientProof: string,
	) {
		const response = await this.options.fetchForMember(authorizationPath(scope), {
			method: "POST",
			headers: requestHeaders,
			body: JSON.stringify({
				call: callIdentity(scope.call),
				task,
				recipient_proof: recipientProof,
				commit_token: token,
			}),
			signal,
		});
		if (!response.ok) throw new Error("写操作的授权已失效");
		const receipt: { data?: { accepted?: boolean } } = await response.json();
		if (receipt.data?.accepted !== true) throw new Error("写操作的授权未获确认");
	}

	private async revoke(scope: Context, token: string) {
		const response = await this.options.fetchForMember(authorizationPath(scope), {
			method: "POST",
			headers: requestHeaders,
			body: JSON.stringify({ call: callIdentity(scope.call), revoke_token: token }),
			signal: AbortSignal.timeout(2500),
		});
		await response.body?.cancel();
	}

	private async run(
		runtime: ComputerUseRuntime & { weatherDedup: boolean },
		display: string,
		args: Record<string, unknown>,
		scope: Context,
		sessionSignal: AbortSignal,
	) {
		const parsed = ComputerUseTaskSchema.safeParse(args);
		if (!parsed.success) return { output: "Computer Use 任务参数无效。", is_error: true };
		const task = parsed.data;
		if (!this.options.hasDisplay(display)) return { output: "屏幕已更改，请重新授权。", is_error: true };
		const action = task.action;
		const weatherAction = action?.action === "send_hangzhou_weather_dingtalk_self" ? action : undefined;
		const readWeather = this.options.readHangzhouWeather;
		if (weatherAction && (!runtime.weatherDedup || !readWeather))
			return { output: "杭州天气任务需要支持查重的 Freefall 组件。尚未发送。", is_error: true };
		const recipientProof = action
			? ComputerUseRecipientProofSchema.safeParse(
					await runSelfChatCommand(
						runtime.client,
						display,
						"kit-probe-self",
						{
							action: "send_dingtalk_self",
							recipient: action.recipient,
							message: action.action === "send_dingtalk_self" ? action.message : "杭州天气",
						},
						sessionSignal,
					).catch(() => ""),
				).data
			: undefined;
		if (action && !recipientProof)
			return { output: "请先在所选屏幕打开可核实的钉钉本人私聊。尚未发送。", is_error: true };
		const grant = await this.approve(task, display, scope, sessionSignal, recipientProof);
		if (!grant) return { output: "用户取消了 Computer Use 任务。", is_error: true };
		const { signal } = grant;
		let relay: Awaited<ReturnType<typeof createPlannerRelay>> | undefined;
		let dir: string | undefined;
		let brain: ChildProcess | undefined;
		let client: ChildProcess | undefined;
		let weather: HangzhouWeather | undefined;
		let weatherStep = "浏览器核实今日杭州天气";
		let committed = false;
		const stop = () => {
			stopProcess(client);
			stopProcess(brain);
			relay?.close();
			weather?.close();
		};
		signal.addEventListener("abort", stop, { once: true });
		try {
			signal.throwIfAborted();
			if (weatherAction && readWeather && recipientProof) {
				weather = await readWeather(display, signal);
				weatherStep = "核验同一调用的钉钉权限";
				await this.commit(task, scope, grant.token, signal, recipientProof);
				signal.throwIfAborted();
				if (!this.options.hasDisplay(display)) throw new Error("屏幕已更改");
				committed = !weatherAction.verify_only;
				weatherStep = "同屏切换与本人私聊回读";
				const receipt = await runSelfChatCommand(
					runtime.client,
					display,
					weatherAction.verify_only ? "kit-verify-weather-self" : "kit-send-self",
					{
						action: "send_dingtalk_self",
						recipient: weatherAction.recipient,
						message: weather.message,
						recipient_proof: recipientProof,
						weather_date_label: weather.dateLabel,
						verify_only: weatherAction.verify_only,
					},
					signal,
				);
				if (receipt !== "delivered" && receipt !== "already-delivered") throw new Error("钉钉送达状态未知");
				return {
					output: JSON.stringify({
						action: weatherAction.action,
						recipient: weatherAction.recipient,
						weather: weather.message,
						status: receipt,
					}),
					is_error: false,
				};
			}
			relay = await createPlannerRelay(this.options.fetchForMember, scope, grant.token, signal);
			dir = await mkdtemp(join(tmpdir(), "kit-computer-use-"));
			const config = join(dir, "freefall.toml");
			await writeFile(config, "max_seconds = 130\nmax_turns = 18\nlog_sessions = false\n", {
				mode: 0o600,
			});
			const reservation = createServer();
			const port = await openPort(reservation);
			await new Promise<void>((resolve) => reservation.close(() => resolve()));
			signal.throwIfAborted();
			const env = {
				...Object.fromEntries(
					["PATH", "HOME", "TMPDIR", "LANG"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
				),
				FREEFALL_OPENAI_COMPATIBLE_BASE_URL: relay.url,
				OPENAI_COMPATIBLE_API_KEY: relay.key,
				FREEFALL_DATA_DIR: dir,
				FREEFALL_LOG_SESSIONS: "false",
				FREEFALL_OWNER_TOKEN: randomBytes(32).toString("hex"),
			};
			brain = spawn(
				runtime.python,
				[
					"-I",
					"-m",
					"freefall.cli",
					"serve",
					"--host",
					"127.0.0.1",
					"--port",
					String(port),
					"--config",
					config,
					"--provider",
					`openai-compatible:${taskModel}`,
					"--decider",
					"local",
					"--only-named-hosted",
				],
				{ cwd: dir, env, stdio: ["ignore", "pipe", "ignore"] },
			);
			await ready(brain, (line) => line.includes(`brain listening on ws://127.0.0.1:${port}/`), signal);
			if (!this.options.hasDisplay(display)) throw new Error("屏幕已更改");
			client = spawn(
				runtime.client,
				[
					"connect",
					"--brain",
					`ws://127.0.0.1:${port}/v1/session`,
					"--capture",
					"screen",
					"--display-id",
					display,
					"--mode",
					"dry-run",
					"--confirm",
					"no",
				],
				{ cwd: dir, env, stdio: ["ignore", "pipe", "ignore"] },
			);
			await ready(client, (line) => line.includes("frame seq="), signal);
			const observation = await runFreefallDesktopTask(runtime.python, port, task.text, signal);
			if (observation.is_error && observation.output.includes("command failed or denied")) {
				return {
					output:
						"Freefall 已停止屏幕观察。当前仅可读取选定显示器上已打开的内容。请先打开目标页面再发起新任务。本次未提交发送。",
					is_error: true,
				};
			}
			if (action?.action !== "send_dingtalk_self" || !recipientProof || observation.is_error) return observation;
			const summary = JSON.parse(observation.output) as { outcome?: string };
			if (summary.outcome !== "completed") return { output: "屏幕读取未完成，未执行发送。", is_error: true };
			signal.throwIfAborted();
			await this.commit(task, scope, grant.token, signal, recipientProof);
			if (!this.options.hasDisplay(display)) throw new Error("屏幕已更改");
			committed = true;
			const receipt = await runSelfChatCommand(
				runtime.client,
				display,
				"kit-send-self",
				{ ...action, recipient_proof: recipientProof },
				signal,
			);
			if (receipt !== "delivered") throw new Error("钉钉送达状态未知");
			return {
				output: JSON.stringify({
					observation: summary,
					action: action.action,
					recipient: action.recipient,
					status: "delivered",
				}),
				is_error: false,
			};
		} catch (error) {
			return {
				output: weatherAction?.verify_only
					? `${error instanceof ComputerUseReadbackError ? error.message : `${weatherStep}未通过`}。此次授权仅查重，未发送。`
					: committed
						? "无法确认钉钉送达，请回读原私聊。不要重发。"
						: weatherAction
							? "杭州天气查询或发送授权未核实。尚未发送。"
							: "Computer Use 已停止或未就绪，请独立核对桌面状态。",
				is_error: true,
			};
		} finally {
			signal.removeEventListener("abort", stop);
			stop();
			await Promise.allSettled([
				dir ? rm(dir, { recursive: true, force: true }) : undefined,
				this.revoke(scope, grant.token),
			]);
		}
	}

	async enable() {
		if (!this.supported()) throw new Error("此设备不支持 Computer Use");
		this.close();
		const generation = new AbortController();
		this.generation = generation;
		try {
			const display = await this.options.chooseDisplay();
			if (!display || generation.signal.aborted) return false;
			const installed = await installComputerUse(
				this.options.cache,
				this.options.release,
				this.options.developmentRoot,
				AbortSignal.any([generation.signal, AbortSignal.timeout(240_000)]),
			);
			generation.signal.throwIfAborted();
			const { stdout } = await exec(installed.client, ["doctor"], { signal: generation.signal, timeout: 8000 });
			const lines = stdout.split("\n");
			const runtime = {
				...installed,
				weatherDedup: lines.some((line) => line.trim() === "capability: kit-weather-dedup-v1"),
			};
			if (!lines.some((line) => line.trim() === "capability: kit-scoped-actions-v1"))
				throw new Error("Freefall 组件不支持本次任务授权，请更新组件");
			if (
				!this.options.hasDisplay(display) ||
				!lines.some((line) => line.trimStart().startsWith(`display ${display}:`))
			)
				throw new Error("所选显示器不可用，请重新授权");
			if (
				!["Screen Recording", "Accessibility", "Post events", "Listen to input"].every((permission) =>
					lines.some((line) => line.startsWith(`ok   ${permission}`)),
				)
			)
				throw new Error("请为 Freefall 授予屏幕录制、辅助功能和输入监控权限");
			generation.signal.throwIfAborted();
			const host = await createLocalTools({
				workspace: this.options.cache,
				serverOrigin: this.options.serverOrigin,
				computerUse: {
					parameters: computerUseTaskParameters(),
					run: (args, scope, signal) =>
						this.run(runtime, display, args, scope, AbortSignal.any([signal, generation.signal])),
				},
			});
			if (generation.signal.aborted) {
				await host.close();
				return false;
			}
			this.runtime = host;
			return true;
		} finally {
			if (!this.runtime && this.generation === generation) this.close();
		}
	}

	request(input: unknown) {
		return this.runtime?.request(input);
	}

	close() {
		this.generation?.abort();
		this.generation = undefined;
		const old = this.runtime;
		this.runtime = undefined;
		void old?.close().catch(() => {});
	}
}
