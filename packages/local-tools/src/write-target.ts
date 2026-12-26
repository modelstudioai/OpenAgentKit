import { z } from "zod";
import { isFilePath } from "./files.js";
import { failure, type Result, sha, success } from "./tools.js";

export const writeTargetSchema = z
	.strictObject({
		location: z.enum(["local", "cloud", "none", "confirm"]),
		path: z.string().min(1).max(512).optional(),
		source: z.literal("inferred").optional(),
	})
	.refine(({ location, path }) => {
		if (path === undefined) return true;
		if (location === "local") return isFilePath(path);
		return (
			location === "cloud" &&
			/^\/mnt\/session\/(outputs|workspace)\//.test(path) &&
			!/[\\:]|\p{Cc}/u.test(path) &&
			path
				.slice(1)
				.split("/")
				.every((part) => !!part && part !== "." && part !== ".." && part.trim() === part)
		);
	});
type WriteTarget = z.infer<typeof writeTargetSchema>;
interface Turn {
	target: WriteTarget;
	path?: string;
	blocked: boolean;
	lastDigest?: string | null;
}

type FileCall = { name: string; arguments: Record<string, unknown> };
type Execute = () => Promise<Result>;

function saveDigest(call: FileCall) {
	const { content } = call.arguments;
	return call.name === "kit_local_write" && Object.keys(call.arguments).length === 2 && typeof content === "string"
		? sha(content)
		: null;
}

const readTools = new Set(["kit_local_read", "kit_local_list", "kit_local_glob", "kit_local_grep"]);

/** 只在当前绑定内保留写入选择。同一用户轮次跨子线程共用一个目标，去重账本仍按原调用计。 */
export class TurnWrites {
	private readonly turns = new Map<string, Turn>();

	check(input: {
		turnEventId?: string;
		writeTarget?: WriteTarget;
		approved: boolean;
		call: FileCall;
	}): Result | undefined {
		const { turnEventId, writeTarget, call } = input;
		if (!turnEventId) {
			if (writeTarget || this.turns.size) return failure("本机操作缺少原轮次。");
			return;
		}
		let turn = this.turns.get(turnEventId);
		if (!turn) {
			if (!writeTarget) return;
			turn = { target: writeTarget, blocked: false };
			this.turns.set(turnEventId, turn);
		}
		if (
			turn.target.location !== writeTarget?.location ||
			turn.target.path !== writeTarget.path ||
			turn.target.source !== writeTarget.source
		) {
			turn.blocked = true;
			return failure("本轮写入目标已变化。");
		}
		if (readTools.has(call.name)) return;
		if (call.name !== "kit_local_write" && call.name !== "kit_local_edit")
			return failure("本轮只允许使用本机文件工具。");
		return authorizeWrite(turn, call, input.approved);
	}

	/** 原调用账本保留同 ID 语义。路径已锁定，摘要只保留最近一次实际保存，重放旧回执不影响它。 */
	async run(
		turnEventId: string | undefined,
		call: FileCall,
		once: (execute: Execute) => Promise<Result>,
		execute: Execute,
	) {
		const turn = turnEventId ? this.turns.get(turnEventId) : undefined;
		if (!turn || readTools.has(call.name)) return once(execute);
		if (turn.blocked) return failure("本轮写入状态无法核实，请停止并检查本机结果。");
		// 在访问账本前占位，账本自身失败、取消和结果未知也不能换 ID 重做。
		turn.blocked = true;
		const result = await once(async () => {
			const digest = saveDigest(call);
			if (digest !== null && digest === turn.lastDigest)
				return success("前次已保存，本次重复请求未执行。请勿重试，如需确认当前内容请只读核对。");
			const saved = await execute();
			if (!saved.is_error) turn.lastDigest = digest;
			return saved;
		});
		if (!result.is_error) turn.blocked = false;
		return result;
	}
}

function authorizeWrite(turn: Turn, call: FileCall, approved: boolean) {
	const path = call.arguments.path;
	const { target } = turn;
	const inferred = target.source === "inferred";
	if (turn.blocked || (target.location !== "local" && (target.location !== "confirm" || inferred)))
		return failure("本轮未授权写入本机。");
	const fixed = target.location === "local" ? target.path : undefined;
	const expected = fixed ?? turn.path;
	if (!isFilePath(path) || (expected !== undefined && expected !== path)) {
		turn.blocked = true;
		return failure("本轮未授权写入此文件。");
	}
	// 在访问去重账本和调用文件工具前锁定位置。操作失败、取消或结果未知均不能改写另一文件。
	turn.path = path;
	if ((!fixed || inferred) && !approved) return failure("本次写入需要用户确认目标文件。");
	if (!approved && turn.lastDigest !== undefined && (!turn.lastDigest || turn.lastDigest !== saveDigest(call)))
		return failure("再次修改文件需要用户重新确认。");
}
