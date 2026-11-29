import { defineComponent, h, type PropType } from "vue";

/** 32px 胶囊触发钮（工具栏，与 React 版同 L2 合同）：默认插槽为主文案，`icon`/`trailing`
 * 同名插槽；右侧插槽唯一——内置 chevron-down 只是 `trailing` 缺席时的默认值（已选计数 =
 * 业务 `#trailing` 接管），无 active 态。常作 MenuTrigger 的子元素使用。 */
export const PillButton = defineComponent({
	name: "PillButton",
	inheritAttrs: false,
	props: {
		/** 既不传 trailing 插槽也不要指示时置 false。 */
		chevron: { type: Boolean, default: true },
		type: { type: String as PropType<"button" | "submit" | "reset">, default: "button" },
	},
	setup(props, { attrs, slots }) {
		return () => {
			const { class: className, ...rest } = attrs;
			return h(
				"button",
				{
					...rest,
					type: props.type,
					class: `inline-flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 text-[length:var(--kit-text-label)] font-medium leading-[var(--kit-leading-caption)] text-[var(--kit-fg)] select-none transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:text-[var(--kit-fg-muted)] ${typeof className === "string" ? className : ""}`,
				},
				[
					slots.icon ? h("span", { class: "grid size-4 shrink-0 place-items-center" }, slots.icon()) : null,
					h("span", { class: "min-w-0 truncate" }, slots.default?.()),
					slots.trailing
						? h("span", { class: "grid shrink-0 place-items-center text-[var(--kit-fg-muted)]" }, slots.trailing())
						: props.chevron
							? h(
									"svg",
									{
										"aria-hidden": "true",
										viewBox: "0 0 24 24",
										fill: "none",
										stroke: "currentColor",
										"stroke-width": "1.5",
										"stroke-linecap": "round",
										"stroke-linejoin": "round",
										class: "size-3.5 shrink-0 text-[var(--kit-fg-muted)]",
									},
									[h("path", { d: "m6 9 6 6 6-6" })],
								)
							: null,
				],
			);
		};
	},
});
