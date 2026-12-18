/** 执行耗时文案：单位阶梯为 d/h/m，不足 1 分钟按秒展示并保留一位小数（0.1s）。
 * 秒级向下取整会把百毫秒级的单步执行压成「0s」，这里保留到十分位。 */
export function formatDuration(ms: number): string {
	const total = Math.max(0, Math.round(ms));
	const tenths = Math.round(total / 100);
	if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
	const minutes = Math.floor(tenths / 600);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h${minutes % 60}m`;
	return `${Math.floor(hours / 24)}d${hours % 24}h`;
}
