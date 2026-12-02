import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { ToolError } from "../../../file-tools/errors.js";
import { LineWindow, maxLargeFileLineBytes, validateUtf8 } from "../../../file-tools/line-window.js";
import { maxFileBytes } from "../../core/filesystem.js";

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
		validateUtf8(decoder, chunk);
		digest.update(chunk);
		window.push(chunk);
	}
	if (BigInt(position) !== size) throw new ToolError("conflict");
	validateUtf8(decoder);
	return { ...window.finish(), revision: digest.digest("hex") };
}
