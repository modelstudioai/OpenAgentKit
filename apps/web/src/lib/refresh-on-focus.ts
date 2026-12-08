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
