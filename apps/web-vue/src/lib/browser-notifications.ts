import type { TurnPhase } from "@openagentkit/sdk/chat";

const COMPLETION_NOTIFICATION_THRESHOLD_MS = 5 * 60_000;

/** 只累计当前打开会话处于运行态的时间，审批等待期间暂停计时。 */
export function createTurnCompletionTracker() {
	let previousSessionId: string | null = null;
	let previousPhase: TurnPhase = "idle";
	let runningSince: number | null = null;
	let elapsedMs = 0;

	return (sessionId: string | null, phase: TurnPhase) => {
		const changedSession = previousSessionId !== sessionId;
		const completed =
			sessionId !== null &&
			!changedSession &&
			phase === "idle" &&
			(previousPhase === "running" || previousPhase === "requires_action");
		previousSessionId = sessionId;
		previousPhase = phase;
		if (changedSession) {
			runningSince = null;
			elapsedMs = 0;
		}

		if (sessionId !== null && phase === "running") {
			runningSince ??= performance.now();
		} else if (runningSince !== null) {
			elapsedMs += performance.now() - runningSince;
			runningSince = null;
		}
		const shouldNotify = completed && elapsedMs > COMPLETION_NOTIFICATION_THRESHOLD_MS;
		if (phase === "idle" || phase === "failed" || phase === "interrupted") elapsedMs = 0;
		return { changedSession, completed, shouldNotify };
	};
}

/** Web Notification 是体验页的浏览器能力：权限、展示与降级都留在 Web，不进入 SDK。 */
export interface CompletionNotificationInput {
	title: string;
	body: string;
	tag: string;
	icon?: string;
}

let permissionRequest: Promise<boolean> | null = null;

function notificationApi(): typeof Notification | null {
	if (typeof window === "undefined" || !("Notification" in window)) return null;
	return window.Notification;
}

/** 权限申请必须来自发送等用户手势；已授予/拒绝时直接复用浏览器记忆。 */
export function requestCompletionNotificationPermission(): Promise<boolean> {
	const api = notificationApi();
	if (!api) return Promise.resolve(false);
	if (api.permission === "granted") return Promise.resolve(true);
	if (api.permission === "denied") return Promise.resolve(false);
	if (!permissionRequest) {
		permissionRequest = Promise.resolve()
			.then(() => api.requestPermission())
			.then((permission) => permission === "granted")
			.catch(() => false)
			.finally(() => {
				permissionRequest = null;
			});
	}
	return permissionRequest;
}

/** 通知不可用、未获授权或展示抛错时静默降级，不影响对话本身。 */
export function showCompletionNotification(input: CompletionNotificationInput): boolean {
	const api = notificationApi();
	if (api?.permission !== "granted") return false;
	try {
		const notification = new api(input.title, {
			body: input.body,
			tag: input.tag,
			...(input.icon ? { icon: input.icon } : {}),
			lang: typeof document === "undefined" ? undefined : document.documentElement.lang || undefined,
		});
		notification.onclick = () => {
			window.focus();
			notification.close();
		};
		return true;
	} catch {
		return false;
	}
}
