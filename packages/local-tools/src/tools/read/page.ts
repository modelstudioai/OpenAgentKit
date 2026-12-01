import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { TextDecoder } from "node:util";
import { ToolError } from "../../core/errors.ts";
import { maxFileBytes, maxResultBytes } from "../../core/filesystem.ts";

const maxLargeFileLineBytes = 8 * 1024;

// 按原始字节界定行，CRLF 跨块时也能原样保留。只留当前页及正在收集的一行。
class LineWindow {
	private number = 1;
	private size = 0;
	private lastByte = -1;
	private pageBytes = 0;
	private nextOffset: number | null = null;
	private readonly lines: string[] = [];
	private readonly truncated: number[] = [];
	private readonly prefix: Buffer;
	private readonly offset: number;
	private readonly limit: number;
	constructor(offset: number, limit: number, maxLineBytes: number) {
		this.offset = offset;
		this.limit = limit;
		this.prefix = Buffer.allocUnsafe(maxLineBytes);
	}

	push(chunk: Buffer) {
		let start = 0;
		while (start < chunk.length && this.nextOffset === null) {
			const lf = chunk.indexOf(10, start);
			const end = lf === -1 ? chunk.length : lf;
			const length = end - start;
			if (length > 0) {
				if (this.number >= this.offset && this.size < this.prefix.length)
					chunk.copy(this.prefix, this.size, start, Math.min(end, start + this.prefix.length - this.size));
				this.size += length;
				this.lastByte = chunk[end - 1]!;
			}
			if (lf === -1) break;
			this.finishLine(true);
			start = lf + 1;
		}
	}

	private finishLine(hasLf: boolean) {
		if (this.number >= this.offset) this.keepLine(hasLf);
		this.number += 1;
		this.size = 0;
		this.lastByte = -1;
	}

	private keepLine(hasLf: boolean) {
		const hasCrLf = hasLf && this.lastByte === 13;
		const bodySize = this.size - (hasCrLf ? 1 : 0);
		const clipped = bodySize > this.prefix.length;
		// 截断点可能落在 UTF-8 字符中间，流式解码会保留而不输出该不完整字符。
		const head = this.prefix.subarray(0, Math.min(bodySize, this.prefix.length));
		const text =
			new TextDecoder("utf-8", { ignoreBOM: true }).decode(head, { stream: clipped }) +
			(hasCrLf ? "\r\n" : hasLf ? "\n" : "");
		const bytes = Buffer.byteLength(text);
		if (this.lines.length === this.limit || this.pageBytes + bytes > maxResultBytes) {
			this.nextOffset = this.number;
			return;
		}
		this.lines.push(text);
		this.pageBytes += bytes;
		if (clipped) this.truncated.push(this.number);
	}

	finish() {
		if (this.size && this.nextOffset === null) this.finishLine(false);
		return {
			content: this.lines.join(""),
			next_offset: this.nextOffset,
			...(this.truncated.length ? { truncated_lines: this.truncated } : {}),
		};
	}
}

function validate(decoder: TextDecoder, chunk?: Buffer) {
	try {
		decoder.decode(chunk, { stream: chunk !== undefined });
	} catch {
		throw new ToolError("not_text");
	}
}

export async function readPage(file: FileHandle, size: bigint, offset: number, limit: number, signal: AbortSignal) {
	const window = new LineWindow(offset, limit, size <= maxFileBytes ? maxFileBytes : maxLargeFileLineBytes);
	const digest = createHash("sha256");
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	const buffer = Buffer.allocUnsafe(32 * 1024);
	// revision 属于全文。即使当前页已满，仍校验并散列后续所有原始字节。
	let position = 0;
	while (true) {
		signal.throwIfAborted();
		const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
		if (!bytesRead) break;
		position += bytesRead;
		if (BigInt(position) > size) throw new ToolError("conflict");
		const chunk = buffer.subarray(0, bytesRead);
		if (chunk.includes(0)) throw new ToolError("not_text");
		validate(decoder, chunk);
		digest.update(chunk);
		window.push(chunk);
	}
	if (BigInt(position) !== size) throw new ToolError("conflict");
	validate(decoder);
	return { ...window.finish(), revision: digest.digest("hex") };
}
