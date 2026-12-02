// Bound the serialized receipt, including JSON escaping in the WebSocket envelope.
import { type InvocationResult, isObject, type JsonObject, type ToolInvocation } from "./types.js";

const encoder = new TextEncoder();
export class LocalToolFailure extends Error {
	constructor(
		readonly code: string,
		readonly reason?: string,
		message?: string,
	) {
		super(message ?? code);
	}
}

export function fitsOutput(invocationId: string, output: string) {
	if (output.length > 30_000) return false;
	const frame = { type: "tool.result", invocationId, success: true, output };
	return encoder.encode(JSON.stringify(frame)).length <= 65_536;
}

// Keep the longest prefix that fits a monotone budget. Zero elements must be a valid response.
function countFitting(length: number, fits: (count: number) => boolean) {
	let low = 0;
	let high = length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (fits(mid)) low = mid;
		else high = mid - 1;
	}
	return low;
}

function prefix(text: string, size: number) {
	const end = Math.min(size, text.length);
	return text.slice(0, end > 0 && /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end);
}

function suffix(text: string, size: number) {
	const start = Math.max(0, text.length - size);
	return text.slice(start > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(start)) ? start + 1 : start);
}

function readPage(data: JsonObject, offset: number, fits: (value: JsonObject) => boolean) {
	const lines = (data.content as string).match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const existing = Array.isArray(data.truncated_lines) ? data.truncated_lines : [];
	const page = (count: number): JsonObject => ({
		...data,
		content: lines.slice(0, count).join(""),
		next_offset: count < lines.length ? offset + count : data.next_offset,
		truncated_lines: existing.filter((n) => typeof n === "number" && n < offset + count),
	});
	const count = countFitting(lines.length, (n) => fits(page(n)));
	if (count || !lines.length) return page(count);
	const line = lines[0]!;
	const newline = line.endsWith("\r\n") ? "\r\n" : line.endsWith("\n") ? "\n" : "";
	const clipped = { ...page(1), truncated_lines: [offset] };
	const body = line.slice(0, line.length - newline.length);
	const size = countFitting(body.length, (n) => fits({ ...clipped, content: prefix(body, n) + newline }));
	return { ...clipped, content: prefix(body, size) + newline };
}

function clipJob(job: JsonObject, size: number) {
	const clipped = { ...job };
	for (const field of ["command", "cwd", "error_tail"]) {
		if (typeof job[field] === "string")
			clipped[field] = field === "error_tail" ? suffix(job[field], size) : prefix(job[field], size);
	}
	return clipped;
}

function bashPage(data: JsonObject, size: number) {
	const value: JsonObject = { ...clipJob(data, size), truncated: true };
	if (Array.isArray(data.jobs)) value.jobs = data.jobs.map((job) => (isObject(job) ? clipJob(job, size) : job));
	if (isObject(data.job)) value.job = clipJob(data.job, size);
	for (const field of ["stdout", "stderr"]) {
		const log = data[field];
		if (typeof log === "string") value[field] = isObject(data.job) ? suffix(log, size) : prefix(log, size);
	}
	return value;
}

function clipReceipt(invocation: ToolInvocation, data: JsonObject, fits: (value: JsonObject) => boolean) {
	const bounded = (length: number, page: (size: number) => JsonObject) =>
		page(countFitting(length, (n) => fits(page(n))));
	if (invocation.name === "local_read" && typeof data.content === "string") {
		return readPage(data, Number(invocation.arguments.offset ?? 1), fits);
	}
	if (Array.isArray(data.files)) {
		const files = data.files;
		const page = (n: number) => ({ ...data, files: files.slice(0, n), next_cursor: files[n - 1] });
		const length = countFitting(files.length, (n) => fits(page(n)));
		return length ? page(length) : undefined;
	}
	if (Array.isArray(data.matches)) {
		const matches = data.matches;
		return bounded(matches.length, (n) => ({ ...data, matches: matches.slice(0, n), truncated: true }));
	}
	if (isObject(data.diff) && typeof data.diff.patch === "string") {
		const diff = data.diff;
		const patch = data.diff.patch;
		return bounded(patch.length, (n) => ({ ...data, diff: { ...diff, patch: prefix(patch, n), truncated: true } }));
	}
	if (invocation.name === "local_bash") return bounded(30_000, (n) => bashPage(data, n));
}

export function localReceipt(invocation: ToolInvocation, data: unknown): InvocationResult {
	const output = typeof data === "string" ? data : JSON.stringify(data);
	if (typeof output === "string" && fitsOutput(invocation.invocationId, output)) return { success: true, output };
	const fits = (value: JsonObject) => fitsOutput(invocation.invocationId, JSON.stringify(value));
	const clipped = isObject(data) ? clipReceipt(invocation, data, fits) : undefined;
	if (clipped && fits(clipped)) return { success: true, output: JSON.stringify(clipped) };
	return { success: false, error: "tool_result_too_large" };
}
