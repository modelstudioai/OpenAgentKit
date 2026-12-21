import { KitPortalProvider, Menu, MenuContent, MenuItem, MenuTrigger } from "@openagentpack/kit-chat-ui";

// 无 preflight 的宿主把 reset 作用域罩住弹层落点：弹层挂进带隔离属性的容器而非 body。
export function ScopedMenu({ portalContainer }: { portalContainer: HTMLElement | null }) {
	return (
		<KitPortalProvider container={portalContainer}>
			<Menu>
				<MenuTrigger asChild>
					<button type="button">操作</button>
				</MenuTrigger>
				<MenuContent>
					<MenuItem onSelect={() => {}}>重命名</MenuItem>
				</MenuContent>
			</Menu>
		</KitPortalProvider>
	);
}
