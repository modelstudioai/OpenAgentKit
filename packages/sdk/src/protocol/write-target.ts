import { z } from "zod";
import { clarificationFunctionName, hasCompleteClarification } from "./clarifications.ts";
import { isDirectLocalTool, isLocalReadTool } from "./direct-local-tools.ts";
import {
	eventDataOf,
	functionEventCompleted,
	functionThreadOf,
	isInboxOnly,
	isMainTurnEnd,
	type SessionEvent,
	threadIdOf,
} from "./events.ts";

/** 单轮单文件限制。未提供路径时仍须在实际写入时确认，不传本机绝对路径。 */
export const WriteTargetSchema = z
	.strictObject({
		location: z.enum(["local", "cloud", "none", "confirm"]),
		path: z.string().min(1).max(512).optional(),
		source: z.literal("inferred").optional(),
	})
	.refine(({ location, path }) => {
		if (path === undefined) return true;
		if (location !== "cloud" && location !== "local") return false;
		if (location === "cloud" && !/^\/mnt\/session\/(outputs|workspace)\//.test(path)) return false;
		const relative = location === "cloud" ? path.slice(1) : path;
		return (
			!/[\\:]/.test(path) &&
			!/\p{Cc}/u.test(path) &&
			relative.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part === part.trim())
		);
	}, "请指定本机工作区相对路径或云端交付目录下的完整路径");
export type WriteTarget = z.infer<typeof WriteTargetSchema>;

/** 仅判断文件是否在本轮目标范围内。调用方仍须核验绑定、审批和同轮已锁定的路径。 */
export function matchesWriteTarget(target: WriteTarget, location: "local" | "cloud", path: unknown): path is string {
	const ask = target.location === "confirm" && target.source === undefined;
	return (
		(target.location === location || ask) &&
		typeof path === "string" &&
		(target.path === undefined || target.path === path) &&
		WriteTargetSchema.safeParse({ location, path }).success
	);
}

const label = {
	local: "仅本机授权项目，使用 kit_local_write 或 kit_local_edit，不生成云端副本",
	cloud: "仅云端沙箱，不修改本机",
	none: "只读，禁止写入或生成副本",
	confirm: "保存前确认位置，不确定时用 kit_ask_user 询问，不自行选择交付目录",
};
const prefix = "【本轮文件写入限制】";
const inferred = "自动识别，";
function directive(target: WriteTarget) {
	const origin = target.source === "inferred" ? inferred : "";
	return (
		prefix +
		origin +
		label[target.location] +
		(target.path === undefined ? "" : `，目标文件 ${JSON.stringify(target.path)}`)
	);
}

/** 作为用户可见的约束随消息一起发送、计入幂等校验。它只能缩小已有权限，不能批准任何操作。 */
export function composeWriteTarget(text: string, target: WriteTarget) {
	return `${directive(WriteTargetSchema.parse(target))}\n${text}`;
}

function parseDirective(line: string): WriteTarget | undefined {
	if (!line.startsWith(prefix)) return;
	const origin = line.startsWith(prefix + inferred) ? { source: "inferred" as const } : {};
	for (const location of Object.keys(label) as WriteTarget["location"][]) {
		const target = { location, ...origin };
		const base = directive(target);
		if (line === base) return target;
		if (!line.startsWith(`${base}，目标文件 `)) continue;
		try {
			const parsed = WriteTargetSchema.safeParse({
				...target,
				path: JSON.parse(line.slice(`${base}，目标文件 `.length)),
			});
			if (parsed.success && directive(parsed.data) === line) return parsed.data;
		} catch {
			/* 标记不完整时只读。 */
		}
	}
	return { location: "none" };
}

export function parseToolArguments(value: unknown): Record<string, unknown> | undefined {
	try {
		const args: unknown = typeof value === "string" ? JSON.parse(value) : value;
		if (args && typeof args === "object" && !Array.isArray(args)) return args as Record<string, unknown>;
	} catch {
		/* 未知参数不作为授权依据。 */
	}
}

/** 从已知通道的实际待办提取写入提议。模型不能另传位置或授权来改变工具语义。 */
export function matchFileWrite(
	target: WriteTarget,
	channel: "local" | "cloud",
	request: { name: string; arguments: unknown; tool_type?: string },
) {
	const args = parseToolArguments(request.arguments);
	if (!args) return;
	const local = channel === "local";
	if (local ? request.tool_type !== undefined : request.tool_type !== "builtin") return;
	const operation = local ? localWrites.get(request.name) : request.name;
	if (operation !== "write" && operation !== "edit") return;
	const path = local ? args.path : args.file_path;
	const alias = local ? args.file_path : args.path;
	if (alias !== undefined && alias !== path) return;
	if (matchesWriteTarget(target, channel, path)) return { location: channel, operation, path } as const;
}

const localWrites = new Map<string, "write" | "edit">([
	["kit_local_write", "write"],
	["kit_local_edit", "edit"],
]);

function clarificationEvent(event: SessionEvent, questions: Map<string, unknown>) {
	const data = eventDataOf(event);
	const ask = event.type === "function_call" && data?.name === clarificationFunctionName;
	if (!ask && event.type !== "function_call_output") return;
	if (typeof data?.call_id !== "string" || !data.call_id) return { invalid: true } as const;
	const thread = functionThreadOf(event);
	if (!thread) return { invalid: true } as const;
	const key = JSON.stringify([thread, data.call_id]);
	if (!ask && !questions.has(key)) return;
	const failed = event.is_error || event.metadata?.is_error || data.is_error || !functionEventCompleted(event);
	if (failed) return { invalid: true } as const;
	return { ask, key, data };
}

function unresolvedQuestion(events: readonly SessionEvent[]) {
	const questions = new Map<string, unknown>();
	const answered = new Set<string>();
	for (const e of events) {
		const action = clarificationEvent(e, questions);
		if (!action) continue;
		if (action.invalid) return true;
		const { ask, key, data } = action;
		if (ask) {
			if (questions.has(key)) return true;
			questions.set(key, data.arguments);
			continue;
		}
		if (answered.has(key) || !hasCompleteClarification(questions.get(key), data.output)) return true;
		answered.add(key);
	}
	return questions.size !== answered.size;
}

function isLocalChange(event: SessionEvent) {
	const data = eventDataOf(event);
	if (event.type !== "function_call") return false;
	if (isDirectLocalTool(data?.name)) return !isLocalReadTool(data?.name);
	return data?.name === "kit_local_call";
}

function writeTurnStart(events: readonly SessionEvent[]) {
	let steer = -1;
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i]!;
		// 终态本身不影响本轮保存证明。只有它之后的新引导不能再继承此前的写入目标。
		if (steer >= 0 && isMainTurnEnd(event)) return steer;
		if (event.type !== "message" || event.role !== "user" || threadIdOf(event) || isInboxOnly(event)) continue;
		if (event.metadata?.kit_delivery !== "steer") return i;
		steer = i;
	}
	return -1;
}

/** 只采用主轮用户消息首行。模型输出、工具参数、澄清选项都不能改变限制。 */
export function writeScope(events: readonly SessionEvent[]) {
	const start = writeTurnStart(events);
	if (start < 0) return;
	const text = events[start]?.content?.map((b) => (b.type === "text" ? b.text : "")).join("") ?? "";
	// 实际新轮和转为引导的事件都可能保留 next_turn 和 completed，不能用其正文或原轮目标授权写入。
	const target: WriteTarget | undefined = events[start]?.metadata?.kit_delivery
		? { location: "none" }
		: parseDirective(text.split("\n", 1)[0] ?? "");
	if (!target) return;
	const writes = new Set<string>();
	const current = events.slice(start + 1);
	const local = current.some(isLocalChange);
	const unanswered = unresolvedQuestion(current);
	for (const event of current) {
		const data = eventDataOf(event);
		if (event.type === "tool_approval_request" && !isCloudRead(data?.tool_type, data?.name)) {
			writes.add(event.event_id ?? "");
		}
	}
	return { target, local, writes, unanswered };
}

export function isCloudRead(type: unknown, name: unknown) {
	return type === "builtin" && (name === "read" || name === "grep" || name === "glob");
}
