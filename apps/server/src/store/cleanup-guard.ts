import { AsyncLocalStorage } from "node:async_hooks";
import { MigrationError } from "./external-execution.ts";

// 仅限制应用及账号命令的连接。底层迁移器还用于离线生成和历史快照回放。
export const applicationMigration = new AsyncLocalStorage<"startup" | "approved-cleanup">();
export function guardCleanup(applied: Set<string>) {
	const mode = applicationMigration.getStore();
	if (!mode || applied.has("049_auth_credential_cleanup")) return;
	if (mode !== "approved-cleanup" || !applied.has("048_auth_identity_backfill"))
		throw new MigrationError("当前数据库需继续使用兼容包，请通过 auth-upgrade 复核 048 并显式批准 049");
}
