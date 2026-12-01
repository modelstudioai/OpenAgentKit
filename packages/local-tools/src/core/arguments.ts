import { z } from "zod";
import { isVisibleRelativePath } from "./filesystem.ts";

export const filePath = z.string().min(1).max(4096).describe("授权目录内的相对或绝对路径");
export const pageCursor = filePath
	.refine(isVisibleRelativePath)
	.optional()
	.describe("上一次相同查询返回的 next_cursor");
export const fileRevision = z
	.string()
	.regex(/^[a-f0-9]{64}$/)
	.describe("读取或写入时返回的文件版本");
export const globPattern = z.string().min(1).max(256).describe("相对于起始目录的通配模式，例如 **/*.ts");
