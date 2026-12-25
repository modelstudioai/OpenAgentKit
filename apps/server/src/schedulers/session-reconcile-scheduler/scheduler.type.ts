import type { SessionReconcileConfig } from "../../config.ts";
import type { SessionReconcileService } from "../../service/shared/session/session-reconcile.ts";

export interface SessionReconcileSchedulerOptions {
	config: SessionReconcileConfig;
	reconcile: Pick<SessionReconcileService, "runWindow" | "stop">;
	now?: () => Date;
}
