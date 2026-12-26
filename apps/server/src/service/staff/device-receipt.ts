import { createHash } from "node:crypto";
import type { DeviceJob } from "@openagentkit/device-server";
import {
	eventDataOf,
	pendingLocalAgentRequest,
	type SessionEvent,
	sessionStatusOf,
	stopReasonOf,
} from "@openagentkit/sdk/protocol";

function matchesOutput(receipt: SessionEvent, job: DeviceJob) {
	const { thread_id, session_thread_id, event_status } = receipt.metadata ?? {};
	if (thread_id != null && session_thread_id != null && thread_id !== session_thread_id) return false;
	if ((thread_id ?? session_thread_id ?? "thrd_main") !== (job.threadId ?? "thrd_main")) return false;
	if (!receipt.event_id || receipt.role !== "tool" || (event_status != null && event_status !== "completed"))
		return false;
	const data = eventDataOf(receipt);
	if (typeof data?.output !== "string" || digest(data.output) !== job.resultDigest) return false;
	try {
		const result = JSON.parse(data.output);
		return (
			result.call === job.callId &&
			result.round === job.round &&
			(result.result.status !== "done") === !!(receipt.is_error || receipt.metadata?.is_error || data.is_error)
		);
	} catch {
		return false;
	}
}

const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

/** 仅核对已经存在的工具回执，不能用于派单或开工。 */
export function verifiedDeviceReceipt(events: readonly SessionEvent[], job: DeviceJob) {
	const outputs = events.filter((e) => e.type === "function_call_output" && eventDataOf(e)?.call_id === job.callId);
	const [receipt] = outputs;
	if (outputs.length !== 1 || !receipt || !matchesOutput(receipt, job)) return;
	// 百炼接受回填后，先发 running 再写入 function_call_output。只在原输出已核实后略过紧邻的恢复标记。
	let end = events.indexOf(receipt);
	const previous = events[end - 1];
	if (
		previous &&
		sessionStatusOf(previous) === "running" &&
		!stopReasonOf(previous) &&
		!previous.is_error &&
		!previous.metadata?.is_error
	)
		end--;
	const req = pendingLocalAgentRequest(
		{ round: job.round, turnEventId: job.turnEventId, targets: [{ target: job.target, writable: job.write }] },
		events.slice(0, end),
		[job.callId],
	);
	if (!req || digest(req) !== job.requestDigest) return;
	return receipt;
}
