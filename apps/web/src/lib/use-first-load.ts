import { useEffect, useRef, useState } from "react";

/**
 * 首轮加载完成标记：从「请求开始」到「请求回落」记为完成，之后的后台刷新
 * （窗口聚焦、定时重取）不再把首屏骨架重新亮起来。
 */
export function useFirstLoadDone(loading: boolean): boolean {
	const [done, setDone] = useState(false);
	const started = useRef(false);
	useEffect(() => {
		if (loading) started.current = true;
		else if (started.current) setDone(true);
	}, [loading]);
	return done;
}
