// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { KitPortalProvider } from "../src/components/kit-portal/index.tsx";
import { Menu, MenuContent, MenuItem } from "../src/components/menu/index.tsx";

// jsdom 未实现 ResizeObserver：Radix Popper 量宽依赖，补空桩避免弹层 effect 抛错。
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
async function mount(children: React.ReactNode) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => {
		root.render(children);
	});
	return host;
}

function menu() {
	return (
		<Menu open>
			<MenuContent>
				<MenuItem onSelect={() => undefined}>上传图片</MenuItem>
			</MenuContent>
		</Menu>
	);
}

afterEach(async () => {
	await act(async () => {
		while (roots.length) roots.pop()?.unmount();
	});
	document.body.innerHTML = "";
});

describe("KitPortalProvider", () => {
	// 未包裹时保持历史行为：Radix popper wrapper 直落 body。
	it("未配置 Provider 时弹层回退挂 body", async () => {
		await mount(menu());
		expect(document.body.innerHTML).toContain("上传图片");
	});

	it("配置容器后弹层挂到容器内，不再直落 body", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const host = await mount(<KitPortalProvider container={container}>{menu()}</KitPortalProvider>);
		expect(container.innerHTML).toContain("上传图片");
		const strays = Array.from(document.body.children).filter(
			(node) => node !== host && node !== container && "radixPopperContentWrapper" in (node as HTMLElement).dataset,
		);
		expect(strays).toEqual([]);
	});

	it("容器未就绪（null）时弹层回退 body，不静默丢失", async () => {
		await mount(<KitPortalProvider container={null}>{menu()}</KitPortalProvider>);
		expect(document.body.innerHTML).toContain("上传图片");
	});
});
