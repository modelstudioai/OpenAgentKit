import { type ComponentProps, forwardRef } from "react";

/** 32px 胶囊触发钮（工具栏）：`[icon 16] [主文案] [右侧指示]`，右侧插槽唯一——
 * 内置 chevron-down 只是 `trailing` 缺席时的默认值（已选计数 = 业务传 `trailing={<span>3</span>}` 接管，
 * 不设独立 count 通道）；无 active 态（设计稿无选中视觉证据，真出现单开形态再加）。
 * 常作 `MenuTrigger asChild` 的子元素使用；与 `MenuSubTrigger` 的区别是这里是独立 button。 */
export const PillButton = forwardRef<
	HTMLButtonElement,
	ComponentProps<"button"> & {
		/** 行首 16px 图标。 */
		icon?: React.ReactNode;
		/** 右侧唯一插槽：传值即整体接管（计数、图标）；缺省渲染 chevron-down。 */
		trailing?: React.ReactNode;
		/** 既不传 trailing 也不要指示时置 false。 */
		chevron?: boolean;
	}
>(function PillButton({ className, children, icon, trailing, chevron = true, type = "button", ...props }, ref) {
	const hasTrailing = trailing !== undefined && trailing !== null;
	return (
		<button
			ref={ref}
			type={type}
			className={`inline-flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 text-[length:var(--kit-text-label)] font-medium leading-[var(--kit-leading-caption)] text-[var(--kit-fg)] select-none transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:text-[var(--kit-fg-muted)] ${className ?? ""}`}
			{...props}
		>
			{icon ? <span className="grid size-4 shrink-0 place-items-center">{icon}</span> : null}
			<span className="min-w-0 truncate">{children}</span>
			{hasTrailing ? (
				<span className="grid shrink-0 place-items-center text-[var(--kit-fg-muted)]">{trailing}</span>
			) : chevron ? (
				<svg
					aria-hidden="true"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					strokeLinecap="round"
					strokeLinejoin="round"
					className="size-3.5 shrink-0 text-[var(--kit-fg-muted)]"
				>
					<path d="m6 9 6 6 6-6" />
				</svg>
			) : null}
		</button>
	);
});
