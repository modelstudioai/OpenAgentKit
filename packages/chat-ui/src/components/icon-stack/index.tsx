import type { ReactNode } from "react";

/** 重叠堆叠展示（连接器已选 logo 等）：`24px` 圆形条目、`-8px` 负间距重叠、1px 底色描边分隔，
 * 溢出渲染 `+N`（13px/500）。纯展示 primitive，不感知业务；条目默认 `aria-hidden`，
 * 语义名称由调用方在容器上 `aria-label` 表达。 */
export function IconStack({
	items,
	max = 3,
	className,
}: {
	items: ReactNode[];
	/** 参与堆叠的最大条目数，其余折叠为 `+N`。 */
	max?: number;
	className?: string;
}) {
	const shown = items.slice(0, Math.max(0, max));
	const overflow = items.length - shown.length;
	return (
		<span className={`flex items-center ${className ?? ""}`}>
			{shown.map((item, index) => (
				<span
					// 条目与渲染位一一对应且无稳定 ID（纯展示 logo），下标 key 安全。
					key={index}
					aria-hidden="true"
					className={`grid size-6 shrink-0 place-items-center overflow-hidden rounded-full border border-[var(--kit-bg)] bg-[var(--kit-bg-subtle)] ${index > 0 ? "-ml-2" : ""}`}
				>
					{item}
				</span>
			))}
			{overflow > 0 ? (
				<span className="ml-1 shrink-0 text-[length:var(--kit-text-label)] font-medium text-[var(--kit-fg)]">
					{`+${overflow}`}
				</span>
			) : null}
		</span>
	);
}
