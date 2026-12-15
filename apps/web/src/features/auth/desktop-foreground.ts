import type { MemberAuthController } from "@openagentkit/sdk/auth";

/** 只在主窗工作区可见时订阅。事件到达时再次检查，避免 React 清理前的焦点事件绕过交接。 */
export function watchDesktopSession(controller: Pick<MemberAuthController, "getSnapshot" | "retry">) {
	const events = new AbortController();
	function refresh() {
		const { status, pending } = controller.getSnapshot();
		if (document.visibilityState !== "visible" || status !== "signed-in" || pending) return;
		void controller.retry().catch(() => undefined);
	}
	window.addEventListener("focus", refresh, { signal: events.signal });
	document.addEventListener("visibilitychange", refresh, { signal: events.signal });
	return () => events.abort();
}
