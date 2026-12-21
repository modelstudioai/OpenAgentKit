import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeIcon, pascalIconName, syncIcons } from "./gen-icons.mjs";

const SIMPLE = [
	'<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">',
	'<path d="M1 1H3" stroke-width="1.1" stroke="#14151C" stroke-opacity="0.6"/>',
	"</svg>",
].join("\n");

test("归一化：剥离根节点尺寸与 xmlns，颜色统一为 currentColor，几何属性保留", () => {
	const icon = normalizeIcon("demo.svg", SIMPLE);
	assert.equal(icon.name, "DemoIcon");
	assert.equal(icon.viewBox, "0 0 16 16");
	assert.deepEqual(
		icon.rootAttrs.map(([name]) => name),
		["viewBox", "fill"],
	);
	const [path] = icon.children;
	assert.equal(path.tag, "path");
	assert.deepEqual(path.attrs, [
		["d", "M1 1H3"],
		["stroke-width", "1.1"],
		["stroke", "currentColor"],
		["stroke-opacity", "0.6"],
	]);
});

test("归一化：fill/stroke 的 none 保留不染色", () => {
	const icon = normalizeIcon("demo.svg", '<svg viewBox="0 0 8 8"><path d="M1 1H3" fill="none" stroke="none"/></svg>');
	assert.deepEqual(icon.children[0].attrs, [
		["d", "M1 1H3"],
		["fill", "none"],
		["stroke", "none"],
	]);
});

test("归一化：inline style 中的 fill/stroke 改写，其余样式保留", () => {
	const icon = normalizeIcon(
		"demo.svg",
		'<svg viewBox="0 0 8 8"><rect width="4" height="2" style="fill:#14151C;opacity:0.5"/></svg>',
	);
	assert.deepEqual(icon.children[0].attrs, [
		["width", "4"],
		["height", "2"],
		["style", "fill:currentColor;opacity:0.5"],
	]);
});

test("报错：含 defs/渐变等复杂元素的源文件拒绝生成", () => {
	assert.throws(
		() =>
			normalizeIcon("bad.svg", '<svg viewBox="0 0 8 8"><defs><linearGradient id="g"/></defs><path d="M1 1H3"/></svg>'),
		/不支持元素/,
	);
	assert.throws(
		() => normalizeIcon("bad.svg", '<svg viewBox="0 0 8 8"><path d="M1 1H3" fill="url(#g)"/></svg>'),
		/url\(/,
	);
});

test("报错：缺 viewBox 与不规范属性（单引号）", () => {
	assert.throws(() => normalizeIcon("bad.svg", '<svg width="8" height="8"><path d="M1 1H3"/></svg>'), /viewBox/);
	assert.throws(
		() => normalizeIcon("bad.svg", '<svg viewBox="0 0 8 8"><path d=\'M1 1H3\' fill="#14151C"/></svg>'),
		/双引号/,
	);
});

test("命名：kebab 文件名转 Pascal + Icon 后缀", () => {
	assert.equal(pascalIconName("layout-sidebar-right-collapse.svg"), "LayoutSidebarRightCollapseIcon");
	assert.equal(pascalIconName("book.svg"), "BookIcon");
	assert.throws(() => pascalIconName("Book.svg"), /kebab-case/);
});

test("漂移守卫：scripts/kit/icons 与两侧生成物保持一致", () => {
	const result = syncIcons({ write: false });
	assert.deepEqual(result.changed, [], "生成物漂移，运行 pnpm gen:icons");
	assert.ok(result.icons >= 14, `图标数量异常：${result.icons}`);
});
