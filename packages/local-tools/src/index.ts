import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { authorizeAction, type Binding, bindTools } from "./binding.js";
import { createCatalog } from "./catalog.js";
import { Ledger } from "./ledger.js";
import { failure, LocalError, type LocalToolsOptions, message, Privacy } from "./tools.js";

export type { LocalToolsOptions } from "./tools.js";
export { runFreefallDesktopTask } from "./freefall.js";

const identifier = z.string().min(1).max(512);
const requestSchema = z.discriminatedUnion("op", [
	z.strictObject({ op: z.literal("list") }),
	z.strictObject({
		op: z.literal("bind"),
		sessionId: identifier,
		ids: z.array(identifier).min(1).max(256),
		automatic: z.boolean(),
	}),
	z.strictObject({
		op: z.literal("execute"),
		sessionId: identifier,
		approved: z.boolean(),
		call: z.strictObject({
			request_event_id: identifier,
			call_id: identifier,
			session_thread_id: identifier.optional(),
			name: z
				.string()
				.max(64)
				.regex(/^kit_local_[\w-]+$/),
			arguments: z.record(z.string(), z.unknown()),
		}),
	}),
	z.strictObject({ op: z.literal("cancel") }),
	z.strictObject({ op: z.literal("disconnect") }),
]);

type Input = z.infer<typeof requestSchema>;

export interface LocalTools {
	request(input: unknown): Promise<unknown>;
	close(): Promise<void>;
}

function parseRequest(raw: unknown) {
	const parsed = requestSchema.safeParse(raw);
	if (!parsed.success) throw new LocalError("本地工具请求无效。");
	return parsed.data;
}

export async function createLocalTools(options: LocalToolsOptions): Promise<LocalTools> {
	const workspace = await realpath(options.workspace).catch(() => {
		throw new LocalError("请选择可访问的本机工作区目录。");
	});
	if (!(await stat(workspace)).isDirectory()) throw new LocalError("请选择可访问的本机工作区目录。");
	const home = homedir();
	const origin = options.serverOrigin ? new URL(options.serverOrigin).origin : "local";
	const stateDir = resolve(options.stateDir ?? join(home, ".openagentkit", "local-tools"));
	const config = options.mcpConfig
		? await realpath(options.mcpConfig).catch(() => resolve(options.mcpConfig ?? ""))
		: undefined;
	const manual = options.skillsDir ? resolve(options.skillsDir) : undefined;
	const denied = config ? [stateDir, config] : [stateDir];
	const privacy = new Privacy([...denied, ...(manual ? [manual] : []), workspace, home]);
	const ledger = new Ledger(stateDir, origin);
	const catalog = createCatalog({
		workspace,
		mcpConfig: config,
		skillsDir: manual,
		denied,
		privacy,
		computerUse: options.computerUse,
	});
	let binding: Binding | undefined;
	let current: { controller: AbortController; finished: Promise<unknown> } | undefined;
	let closed = false;

	async function execute({ sessionId, call, approved }: Extract<Input, { op: "execute" }>, signal: AbortSignal) {
		const action = authorizeAction(binding, sessionId, call.name, approved);
		if ("is_error" in action) return action;
		return ledger.once(
			sessionId,
			call,
			async () => {
				try {
					const result = await action.run(call.arguments, signal, { sessionId, call });
					signal.throwIfAborted();
					return { ...result, output: privacy.clean(result.output) };
				} catch (error) {
					return failure(signal.aborted ? "操作取消或超时，请核对本机结果。" : message(error));
				}
			},
			signal,
		);
	}

	async function close() {
		closed = true;
		const active = current;
		active?.controller.abort();
		binding = undefined;
		// 先让执行中的工具完成取消握手，再关闭其 MCP 连接。
		await active?.finished.catch(() => {});
		await catalog.close();
	}

	async function discover(signal: AbortSignal) {
		binding = undefined;
		return catalog.list(signal);
	}

	async function request(raw: unknown) {
		const input = parseRequest(raw);
		if (input.op === "disconnect") {
			await close();
			return null;
		}
		if (closed) throw new LocalError("本机连接已关闭。");
		if (input.op === "cancel") {
			current?.controller.abort();
			return null;
		}
		if (current) throw new LocalError("本机操作进行中，请稍后重试。");
		if (input.op === "bind") {
			binding = undefined;
			const next = bindTools(catalog, { ...input, automatic: !options.computerUse && input.automatic });
			binding = next.binding;
			return next.summary;
		}
		const controller = new AbortController();
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(options.computerUse ? 160_000 : 60_000)]);
		const finished = input.op === "list" ? discover(signal) : execute(input, signal);
		current = { controller, finished };
		try {
			return await finished;
		} catch (error) {
			throw new LocalError(message(error));
		} finally {
			current = undefined;
		}
	}

	return { request, close };
}
