import { defineComponent, h, type PropType, type VNode } from "vue";

/** 重叠堆叠展示（连接器已选 logo 等，与 React 版同 L2 合同）：24px 圆形条目、负间距重叠、
 * 1px 底色描边分隔，溢出渲染 `+N`。纯展示；条目默认 aria-hidden，语义名称由调用方
 * 在容器上 aria-label 表达。 */
export const IconStack = defineComponent({
	name: "IconStack",
	props: {
		items: { type: Array as PropType<VNode[]>, default: () => [] },
		max: { type: Number, default: 3 },
	},
	setup(props) {
		return () => {
			const shown = props.items.slice(0, Math.max(0, props.max));
			const overflow = props.items.length - shown.length;
			return h("span", { class: "flex items-center" }, [
				shown.map((item, index) =>
					h(
						"span",
						{
							// 条目与渲染位一一对应且无稳定 ID（纯展示 logo），下标 key 安全。
							key: index,
							"aria-hidden": "true",
							class: `grid size-6 shrink-0 place-items-center overflow-hidden rounded-full border border-[var(--kit-bg)] bg-[var(--kit-bg-subtle)] ${index > 0 ? "-ml-2" : ""}`,
						},
						[item],
					),
				),
				overflow > 0
					? h(
							"span",
							{ class: "ml-1 shrink-0 text-[length:var(--kit-text-label)] font-medium text-[var(--kit-fg)]" },
							`+${overflow}`,
						)
					: null,
			]);
		};
	},
});
