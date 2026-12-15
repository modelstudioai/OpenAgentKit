import { KitError } from "../protocol/index.ts";

/** 部分接入仅在 HTTP 状态里保留拒绝原因。拒绝访问时不允许重试或保留历史。 */
export function accessError(error: unknown): KitError | undefined {
	if (!error || typeof error !== "object") return;
	const status = "status" in error ? error.status : undefined;
	const code =
		status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 404 ? "not_found" : undefined;
	if (code) return new KitError(code, error instanceof Error ? error.message : "无法访问会话");
	if (error instanceof KitError && ["unauthorized", "forbidden", "not_found"].includes(error.code))
		return new KitError(error.code, error.message);
}
