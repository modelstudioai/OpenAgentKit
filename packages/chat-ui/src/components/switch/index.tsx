import type { MouseEvent } from "react";

/** 自研受控开关（`role="switch"` + `aria-checked` 的 button）：28×16 轨道 + 12px 白底滑块，
 * 颜色完全走 kit token（on = `--kit-accent`，off = `--kit-switch-track`），过渡走
 * `--kit-duration-fast` + `--kit-ease-out`，`prefers-reduced-motion` 降级。
 * 菜单行内的「纯视觉」用法由调用方包一层 `aria-hidden` + `pointer-events-none` +
 * `tabIndex={-1}` 的元素（守「不得嵌套交互元素」红线），状态业务持有。 */
export function Switch({
	checked,
	onCheckedChange,
	disabled,
	className,
	"aria-label": ariaLabel,
}: {
	checked: boolean;
	onCheckedChange?: (checked: boolean) => void;
	disabled?: boolean;
	className?: string;
	"aria-label"?: string;
}) {
	const toggle = (event: MouseEvent<HTMLButtonElement>) => {
		event.stopPropagation();
		onCheckedChange?.(!checked);
	};
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={ariaLabel}
			disabled={disabled}
			onClick={toggle}
			data-checked={checked ? "" : undefined}
			className={`relative inline-grid h-4 w-7 shrink-0 cursor-pointer place-items-center rounded-full bg-[var(--kit-switch-track)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] data-[checked]:bg-[var(--kit-accent)] disabled:pointer-events-none disabled:opacity-50 ${className ?? ""}`}
		>
			<span
				aria-hidden="true"
				className="absolute left-0.5 top-0.5 size-3 rounded-full bg-[var(--kit-switch-knob)] shadow-[0_2px_4px_rgb(0_35_11/20%)] transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none data-[checked]:translate-x-3"
				data-checked={checked ? "" : undefined}
			/>
		</button>
	);
}
