import { useEffect, useRef } from "react";
import { subscribeRefreshOnFocus } from "./refresh-on-focus.ts";

/**
 * 窗口重新得到焦点，或从隐藏恢复为可见时刷新。
 * 桌面端可以一直开着：管理端上架之后回到窗口即可看到，不必退出重进。
 */
export function useRefreshOnFocus(reload: () => void) {
	const reloadRef = useRef(reload);
	reloadRef.current = reload;
	useEffect(() => subscribeRefreshOnFocus(() => reloadRef.current()), []);
}
