import { defineComponent, h } from "vue";

/** 自研受控开关（与 React 版同 L2 合同）：28×16 轨道 + 12px 白底滑块，颜色完全走 kit token；
 * `v-model:checked` 双向绑定。菜单行内的「纯视觉」用法由调用方包一层 aria-hidden +
 * pointer-events-none + tabindex=-1 的元素，状态业务持有。 */
export const Switch = defineComponent({
	name: "Switch",
	props: {
		checked: { type: Boolean, default: false },
		disabled: { type: Boolean, default: false },
		ariaLabel: { type: String, default: undefined },
	},
	emits: ["update:checked"],
	setup(props, { emit }) {
		const toggle = (event: MouseEvent) => {
			event.stopPropagation();
			emit("update:checked", !props.checked);
		};
		return () =>
			h(
				"button",
				{
					type: "button",
					role: "switch",
					"aria-checked": props.checked,
					"aria-label": props.ariaLabel,
					disabled: props.disabled,
					onClick: toggle,
					"data-checked": props.checked ? "" : undefined,
					class:
						"relative inline-grid h-4 w-7 shrink-0 cursor-pointer place-items-center rounded-full bg-[var(--kit-switch-track)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] data-[checked]:bg-[var(--kit-accent)] disabled:pointer-events-none disabled:opacity-50",
				},
				[
					h("span", {
						"aria-hidden": "true",
						"data-checked": props.checked ? "" : undefined,
						class:
							"absolute left-0.5 top-0.5 size-3 rounded-full bg-[var(--kit-switch-knob)] shadow-[0_2px_4px_rgb(0_35_11/20%)] transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none data-[checked]:translate-x-3",
					}),
				],
			);
	},
});
