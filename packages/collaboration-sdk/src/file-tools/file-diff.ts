import { textLines } from "./file-text.js";

const encoder = new TextEncoder();
const context = 3;
const maxLines = 200;
const maxBytes = 16 * 1024;

type Row = { kind: " " | "+" | "-"; text: string };

// 位集的一位表示对应前缀的最长公共子序列长度比上一个前缀增加了一行。
// 每次只保留当前行，避免在短行密集的 64 KiB 文件上分配行数平方大小的矩阵。
function prefixLengths(left: string[], right: string[]) {
	const masks = new Map<string, bigint>();
	for (let i = 0; i < right.length; i++) {
		const line = right[i]!;
		masks.set(line, (masks.get(line) ?? 0n) | (1n << BigInt(i)));
	}
	let state = 0n;
	for (const line of left) {
		const matches = masks.get(line);
		if (matches === undefined) continue;
		const candidates = state | matches;
		state = candidates & ~(candidates - ((state << 1n) | 1n));
	}
	const bits = state.toString(2);
	const lengths = new Uint32Array(right.length + 1);
	for (let i = 0; i < right.length; i++) lengths[i + 1] = lengths[i]! + Number(bits[bits.length - 1 - i] === "1");
	return lengths;
}

// 取公共子序列最长的切分点。相同长度时选最靠前的位置以稳定行的排列。
function splitAfter(left: string[], right: string[], mid: number) {
	const forward = prefixLengths(left.slice(0, mid), right);
	const backward = prefixLengths(left.slice(mid).reverse(), [...right].reverse());
	let best = 0;
	let split: number | undefined;
	for (let i = 0; i <= right.length; i++) {
		const length = forward[i]! + backward[right.length - i]!;
		if (length > best) {
			split = i;
			best = length;
		}
	}
	return split;
}

function middleChanges(left: string[], right: string[], rows: Row[]) {
	if (left.length === 1) {
		const match = right.indexOf(left[0]!);
		if (match < 0) rows.push({ kind: "-", text: left[0]! });
		for (const [i, text] of right.entries()) rows.push({ kind: i === match ? " " : "+", text });
		return;
	}
	const mid = Math.floor(left.length / 2);
	const split = left.length && right.length ? splitAfter(left, right, mid) : undefined;
	if (split === undefined) {
		for (const text of left) rows.push({ kind: "-", text });
		for (const text of right) rows.push({ kind: "+", text });
		return;
	}
	changes(left.slice(0, mid), right.slice(0, split), rows);
	changes(left.slice(mid), right.slice(split), rows);
}

// Hirschberg 按中点切分，算出完整、最短的逐行编辑序列，再单独限制展示片段。
function changes(before: string[], after: string[], rows: Row[]) {
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) {
		rows.push({ kind: " ", text: before[start++]! });
	}
	let end = 0;
	while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end++;
	middleChanges(before.slice(start, before.length - end), after.slice(start, after.length - end), rows);
	for (let i = before.length - end; i < before.length; i++) rows.push({ kind: " ", text: before[i]! });
}

type Hunk = { start: number; end: number };

function collectHunks(rows: Row[]) {
	const hunks: Hunk[] = [];
	let added = 0;
	let removed = 0;
	for (const [i, row] of rows.entries()) {
		if (row.kind === " ") continue;
		if (row.kind === "+") added++;
		else removed++;
		const start = Math.max(0, i - context);
		const end = Math.min(rows.length, i + 1 + context);
		const last = hunks.at(-1);
		if (last && start <= last.end) last.end = end;
		else hunks.push({ start, end });
	}
	return { hunks, added, removed };
}

type Preview = { lines: string[]; bytes: number; truncated: boolean };

function append(preview: Preview, line: string) {
	const separatorBytes = preview.lines.length ? 1 : 0;
	const room = maxBytes - preview.bytes - separatorBytes;
	if (preview.lines.length >= maxLines || room <= 0) {
		preview.truncated = true;
		return;
	}
	const encoded = encoder.encode(line);
	if (encoded.length > room) {
		let cut = Math.max(0, room - 3);
		while (cut && (encoded[cut]! & 0xc0) === 0x80) cut--;
		line = new TextDecoder("utf-8", { ignoreBOM: true }).decode(encoded.subarray(0, cut)) + (room >= 3 ? "…" : "");
		preview.truncated = true;
	}
	preview.lines.push(line);
	preview.bytes += separatorBytes + encoder.encode(line).length;
}

function hunkRange(start: number, count: number) {
	return `${count ? start : start - 1},${count}`;
}

function renderPatch(rows: Row[], hunks: Hunk[]) {
	const preview: Preview = { lines: [], bytes: 0, truncated: false };
	let oldStart = 1;
	let newStart = 1;
	let offset = 0;
	for (const hunk of hunks) {
		if (preview.truncated) break;
		oldStart += hunk.start - offset;
		newStart += hunk.start - offset;
		const chunk = rows.slice(hunk.start, hunk.end);
		const oldCount = chunk.filter((row) => row.kind !== "+").length;
		const newCount = chunk.filter((row) => row.kind !== "-").length;
		append(preview, `@@ -${hunkRange(oldStart, oldCount)} +${hunkRange(newStart, newCount)} @@`);
		for (const row of chunk) {
			if (preview.truncated) break;
			append(preview, row.kind + row.text.replace(/\n$/, ""));
			if (!preview.truncated && !row.text.endsWith("\n")) append(preview, "\\ No newline at end of file");
		}
		oldStart += oldCount;
		newStart += newCount;
		offset = hunk.end;
	}
	return { patch: preview.lines.join("\n"), truncated: preview.truncated };
}

export function fileDiff(original: string, updated: string) {
	const rows: Row[] = [];
	if (original !== updated) changes(textLines(original), textLines(updated), rows);
	const { hunks, added, removed } = collectHunks(rows);
	const { patch, truncated } = renderPatch(rows, hunks);
	return { patch, added, removed, truncated };
}
