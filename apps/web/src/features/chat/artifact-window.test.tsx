// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArtifactWindow } from "./artifact-window.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let viewport: HTMLDivElement;
let section: HTMLDetailsElement;
let root: Root;
let offset: number;
let height: number;
let rowHeight: number;
let resize: () => void;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["requestAnimationFrame"] });
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(callback: () => void) {
				resize = callback;
			}
			observe() {}
			disconnect() {}
		},
	);
	viewport = document.createElement("div");
	viewport.dataset.kitAsideScroll = "";
	section = document.createElement("details");
	section.open = true;
	const host = document.createElement("div");
	section.append(document.createElement("summary"), host);
	viewport.append(document.createElement("section"), section);
	document.body.append(viewport);
	root = createRoot(host);
	// jsdom 不计算布局。产物分区前还有其它内容，列表上沿随面板一起滚动。
	offset = 72;
	height = 180;
	rowHeight = 36;
	Object.defineProperty(viewport, "clientHeight", { get: () => height });
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		if (this.tagName === "UL") return new DOMRect(0, offset - viewport.scrollTop, 200, 0);
		return new DOMRect(0, 0, 200, this.tagName === "LI" ? rowHeight : height);
	});
});

afterEach(() => {
	act(() => root.unmount());
	viewport.remove();
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function render(count: number, first = 0) {
	const artifacts = Array.from({ length: count }, (_, i) => ({ file_id: `file-${first + i}` }));
	act(() => {
		root.render(
			<ArtifactWindow artifacts={artifacts}>{(file) => <button type="button">{file.file_id}</button>}</ArtifactWindow>,
		);
	});
}

function tick(change: () => void) {
	act(() => {
		change();
		vi.advanceTimersByTime(32);
	});
}

function scrollTo(index: number) {
	tick(() => {
		viewport.scrollTop = offset + index * rowHeight;
		viewport.dispatchEvent(new Event("scroll"));
	});
}

const row = (index: number) => viewport.querySelector<HTMLButtonElement>(`[aria-posinset="${index + 1}"] button`);
const reservedHeight = () =>
	[...viewport.querySelectorAll("li")].reduce(
		(total, li) => total + (Number.parseFloat(li.style.height) || rowHeight),
		0,
	);

it("万行列表保留全高和上下缓冲，缩减到短列表后移除占位", () => {
	render(10_000);
	scrollTo(5000);
	expect(viewport.querySelectorAll("button")).toHaveLength(5 + 2 * 6);
	expect(row(4994)?.textContent).toBe("file-4994");
	expect(row(5010)?.textContent).toBe("file-5010");
	expect(reservedHeight()).toBe(10_000 * rowHeight);
	scrollTo(9995);
	expect(row(9999)?.textContent).toBe("file-9999");
	render(40);
	expect(viewport.querySelectorAll("button")).toHaveLength(40);
	expect(viewport.querySelector("[aria-hidden]")).toBeNull();
});

it("面板缩放、前区插入或变高、产物折叠后重新展开都能重算可见行", async () => {
	render(1000);
	scrollTo(100);
	offset += 10 * rowHeight;
	await act(async () => {
		viewport.insertBefore(document.createElement("section"), section);
		await Promise.resolve();
		vi.advanceTimersByTime(32);
	});
	expect(row(90)).not.toBeNull();
	offset += 20 * rowHeight;
	tick(resize);
	expect(row(70)).not.toBeNull();
	expect(row(100)).toBeNull();
	section.open = false;
	scrollTo(400);
	expect(row(400)).toBeNull();
	section.open = true;
	tick(() => section.dispatchEvent(new Event("toggle")));
	expect(row(400)).not.toBeNull();
	height = 400;
	rowHeight = 40;
	tick(resize);
	expect(row(360)).not.toBeNull();
	expect(row(375)).not.toBeNull();
	expect(reservedHeight()).toBe(1000 * rowHeight);
});

it("滚离并插入新产物后仍按 file_id 保留焦点和前后 Tab 入口", () => {
	render(1000);
	const button = row(2)!;
	act(() => button.focus());
	scrollTo(600);
	render(1001, -1);
	expect(row(3)).toBe(button);
	expect(document.activeElement).toBe(button);
	expect(row(2)?.textContent).toBe("file-1");
	expect(row(4)?.textContent).toBe("file-3");
	expect(row(600)).not.toBeNull();
	expect(row(300)).toBeNull();
	expect(reservedHeight()).toBe(1001 * rowHeight);
	act(() => row(600)?.focus());
	scrollTo(10);
	expect(document.activeElement).toBe(row(600));
	expect(row(599)).not.toBeNull();
	expect(row(601)).not.toBeNull();
	expect(reservedHeight()).toBe(1001 * rowHeight);
});
