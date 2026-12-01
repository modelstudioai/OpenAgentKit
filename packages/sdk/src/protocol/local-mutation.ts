import { z } from "zod";

const preview = z
	.string()
	.max(16 * 1024)
	.refine((text) => new TextEncoder().encode(text).length <= 16 * 1024 && text.split("\n").length <= 200);

/** 已提交的本地文件变更。片段和增删统计分别有界展示和完整计数。 */
export const LocalFileMutationSchema = z.object({
	path: z.string().min(1).max(4096),
	revision: z.string().regex(/^[a-f0-9]{64}$/),
	operation: z.enum(["create", "update"]),
	diff: z.object({
		patch: preview,
		added: z.number().int().nonnegative().max(65536),
		removed: z.number().int().nonnegative().max(65536),
		truncated: z.boolean(),
	}),
});
