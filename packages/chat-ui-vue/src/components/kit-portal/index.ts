import { computed, defineComponent, type InjectionKey, inject, type PropType, provide, type Ref } from "vue";

// Provider 未包裹时注入值为 undefined（弹层回退 body）；容器未就绪（null）同样回退 body。
const KitPortalKey: InjectionKey<Ref<HTMLElement | null>> = Symbol("kit-portal");

/** 弹层宿主容器 Provider：包在作用域根外层并提供容器后，Menu/Tooltip/SessionSearchDialog 等
 * 组件的弹层挂到该容器（如带隔离属性的 portal 节点），让无 Tailwind preflight 的宿主能把
 * reset 作用域罩住弹层落点；未包裹时回退 body，与既有行为一致。 */
export const KitPortalProvider = defineComponent({
	name: "KitPortalProvider",
	props: {
		container: { type: Object as PropType<HTMLElement | null>, required: true },
	},
	setup(props, { slots }) {
		provide(
			KitPortalKey,
			computed(() => props.container),
		);
		return () => slots.default?.();
	},
});

/** 在渲染函数或 computed 中调用才具备响应性；未配置 Provider 时返回 undefined（回退 body）。 */
export function useKitPortalContainer(): HTMLElement | undefined {
	return inject(KitPortalKey, undefined)?.value ?? undefined;
}
