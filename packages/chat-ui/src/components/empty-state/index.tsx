import type { ReactNode } from "react";

/** 标题默认排版：字号、字重、行高与颜色都取冻结 token。 */
const TITLE = "text-[length:var(--kit-text-title)] font-medium leading-snug text-[var(--kit-fg)]";

export function EmptyState({
	icon,
	title,
	hint,
	loading = false,
	classNames,
}: {
	/** 标题上方的插图/头像位；loading 时以加载指示优先。 */
	icon?: ReactNode;
	title: string;
	hint?: string;
	/** 在同一状态布局内展示加载进度，并向辅助技术播报状态。 */
	loading?: boolean;
	/**
	 * 语义类名覆盖：只开放标题。传入时整体替换默认排版类，不与默认类合并
	 * （Tailwind 同族工具类按值名排序，追加同族类无法保证覆盖顺序）；值仍取主题 token。
	 */
	classNames?: { title?: string };
}) {
	return (
		<div
			role={loading ? "status" : undefined}
			aria-busy={loading || undefined}
			className="grid min-w-0 flex-1 place-items-center px-4 py-8 text-center text-[var(--kit-fg-muted)]"
		>
			<div className="mx-auto flex w-full min-w-0 max-w-lg flex-col items-center gap-3 [overflow-wrap:anywhere]">
				{loading ? (
					<span aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-full bg-[var(--kit-bg-subtle)]">
						<span className="h-2 w-2 rounded-full bg-[var(--kit-fg-muted)] motion-safe:animate-pulse" />
					</span>
				) : icon ? (
					<div className="shrink-0">{icon}</div>
				) : null}
				<div className={classNames?.title ?? TITLE}>{title}</div>
				{hint ? <div className="max-w-md text-[length:var(--kit-text-label)] leading-6">{hint}</div> : null}
			</div>
		</div>
	);
}
