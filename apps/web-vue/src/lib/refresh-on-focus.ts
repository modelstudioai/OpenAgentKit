import type { MemberUsageLimitView } from "@openagentkit/sdk/protocol";

/** 合并窗口聚焦和页面恢复可见的通知。 */
export function subscribeRefreshOnFocus(reload: () => void) {
	let timer = 0;
	const schedule = () => {
		if (document.visibilityState === "hidden") return;
		window.clearTimeout(timer);
		timer = window.setTimeout(reload, 300);
	};
	window.addEventListener("focus", schedule);
	document.addEventListener("visibilitychange", schedule);
	return () => {
		window.clearTimeout(timer);
		window.removeEventListener("focus", schedule);
		document.removeEventListener("visibilitychange", schedule);
	};
}

/** 依据服务端重置点刷新同一份限额与热力图。后台计时器可能被冻结，恢复前台时重新查询。 */
export function subscribeUsageRefresh(view: MemberUsageLimitView, reload: () => void) {
	const unsubscribe = subscribeRefreshOnFocus(reload);
	const now = Date.now();
	const reset = Date.parse(view.day_state.reset_at);
	const cutover = view.cutover_at ? Date.parse(view.cutover_at) : Number.NaN;
	const next = cutover > now && cutover < reset ? cutover : reset;
	const timer = next > now && next - now < 2 ** 31 ? window.setTimeout(reload, next - now) : undefined;
	return () => {
		window.clearTimeout(timer);
		unsubscribe();
	};
}
