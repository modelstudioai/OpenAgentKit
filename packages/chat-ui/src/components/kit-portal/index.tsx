import { createContext, createElement, type ReactNode, useContext } from "react";

// Context 值三态：undefined 表示未配置 Provider（弹层退回 Radix 默认 body 落点，SSR 走其 mounted 门），
// null 表示 Provider 已挂但容器未就绪（同样回退 body），HTMLElement 表示挂到该容器。
const KitPortalContext = createContext<HTMLElement | null | undefined>(undefined);

/** 弹层宿主容器 Provider：包在作用域根外层并提供容器后，Menu/Tooltip/SessionSearchDialog 等
 * 组件的弹层挂到该容器（如带隔离属性的 portal 节点），让无 Tailwind preflight 的宿主能把
 * reset 作用域罩住弹层落点；未包裹时回退 body，与既有行为一致。 */
export function KitPortalProvider({ container, children }: { container: HTMLElement | null; children: ReactNode }) {
	return createElement(KitPortalContext.Provider, { value: container }, children);
}

export function useKitPortalContainer(): HTMLElement | null | undefined {
	return useContext(KitPortalContext);
}
