import type { LocalFileToolErrorCode } from "./errors.js";
import type { fileDiff } from "./file-diff.js";

export type FileToolName = "read" | "glob" | "grep" | "write" | "edit";

export type FileVersion = { path: string; revision: string };

export type FileRead = FileVersion & { content: string; next_offset: number | null; truncated_lines?: number[] };

export type FileWrite = FileVersion & { operation: "create" | "update"; diff: ReturnType<typeof fileDiff> };

export type FilePage = { files: string[]; next_cursor: string | null };
type ReasonCounts = Partial<Record<LocalFileToolErrorCode, number>>;
type Skipped = { files?: ReasonCounts; directories?: ReasonCounts };
export type OnSkipped = (kind: keyof Skipped, reason: LocalFileToolErrorCode) => void;
export type FileMatches = {
	matches: { path: string; line: number; text: string }[];
	truncated: boolean;
	skipped?: Skipped;
};
