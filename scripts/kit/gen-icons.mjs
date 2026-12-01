#!/usr/bin/env node
/**
 * 从 scripts/kit/icons/*.svg 生成图标组件：
 * - packages/chat-ui/src/components/icons/index.tsx（React）
 * - packages/chat-ui-vue/src/components/icons/index.ts（Vue 3）
 *
 * 归一化：剥离根节点 width/height/xmlns/class/id，所有颜色统一为 currentColor
 * （fill="none"/stroke="none" 保留）；含 defs、渐变、image 等复杂元素的源文件直接报错。
 * registry.json 与包导出不由本脚本更新，随组件接线手工维护。
 *
 * 用法：node scripts/kit/gen-icons.mjs [--check]
 * 默认写入；--check 只比对，不一致时退出码 1。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../..");
const iconsSourceDir = join(scriptDir, "icons");
const outputs = [
	{ file: join(repoRoot, "packages/chat-ui/src/components/icons/index.tsx"), framework: "react" },
	{ file: join(repoRoot, "packages/chat-ui-vue/src/components/icons/index.ts"), framework: "vue" },
];

const DEFAULT_SIZE = 16;
const FORBIDDEN_TAGS =
	/^(defs|lineargradient|radialgradient|pattern|image|mask|filter|style|use|foreignobject|script|animate|animatetransform|animatemotion|set)$/;
const COLOR_ATTR = /^(fill|stroke)$/;
// 颜色值：#hex、rgb(a)、hsl(a) 或 CSS 命名色；none/currentColor/inherit 原样保留。
const COLOR_VALUE = /^(#(?:[\da-f]{3,8})|rgba?\([^)]*\)|hsla?\([^)]*\)|[a-z]+)$/i;
const STRIP_ROOT_ATTRS = /^(width|height|xmlns.*|class|id)$/;
const STRIP_CHILD_ATTRS = /^(class|id)$/;
// React JSX 属性名映射（camelCase）；未收录的属性一律报错，不静默透传。
const JSX_ATTR_NAMES = new Map([
	["clip-path", "clipPath"],
	["clip-rule", "clipRule"],
	["d", "d"],
	["fill", "fill"],
	["fill-opacity", "fillOpacity"],
	["fill-rule", "fillRule"],
	["opacity", "opacity"],
	["offset", "offset"],
	["paint-order", "paintOrder"],
	["points", "points"],
	["r", "r"],
	["rx", "rx"],
	["ry", "ry"],
	["stop-color", "stopColor"],
	["stop-opacity", "stopOpacity"],
	["stroke", "stroke"],
	["stroke-dasharray", "strokeDasharray"],
	["stroke-dashoffset", "strokeDashoffset"],
	["stroke-linecap", "strokeLinecap"],
	["stroke-linejoin", "strokeLinejoin"],
	["stroke-miterlimit", "strokeMiterlimit"],
	["stroke-opacity", "strokeOpacity"],
	["stroke-width", "strokeWidth"],
	["transform", "transform"],
	["vector-effect", "vectorEffect"],
	["x", "x"],
	["x1", "x1"],
	["x2", "x2"],
	["y", "y"],
	["y1", "y1"],
	["y2", "y2"],
	["cx", "cx"],
	["cy", "cy"],
]);

export function pascalIconName(svgFileName) {
	if (!/^[a-z][a-z0-9-]*\.svg$/.test(svgFileName)) {
		throw new Error(`图标文件名须为 kebab-case：${svgFileName}`);
	}
	const stem = svgFileName.replace(/\.svg$/, "");
	const pascal = stem
		.split("-")
		.map((part) => part[0].toUpperCase() + part.slice(1))
		.join("");
	return `${pascal}Icon`;
}

/** 解析双引号属性串；解析结果无法完整还原时判定源文件含不规范属性，直接报错。 */
function parseAttrs(raw, file, tag) {
	const attrs = [];
	for (const match of raw.matchAll(/([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"/g)) {
		attrs.push([match[1], match[2]]);
	}
	const rebuilt = attrs.map(([name, value]) => `${name}="${value}"`).join(" ");
	if (rebuilt !== raw.replace(/\s+/g, " ").trim()) {
		throw new Error(`${file} <${tag}>：存在未加双引号或单引号的属性，请先规范源文件`);
	}
	return attrs;
}

function findTagEnd(source, start, file) {
	let quote = null;
	for (let i = start + 1; i < source.length; i++) {
		const ch = source[i];
		if (quote) {
			if (ch === quote) quote = null;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === ">") {
			return i + 1;
		}
	}
	throw new Error(`${file}：存在未闭合的标签`);
}

function skipComment(source, start, file) {
	const end = source.indexOf("-->", start + 4);
	if (end === -1) throw new Error(`${file}：存在未闭合的注释`);
	return end + 3;
}

function parseOpenTag(body, file) {
	const selfClosing = body.endsWith("/");
	const inner = selfClosing ? body.slice(0, -1) : body;
	const nameMatch = inner.match(/^([A-Za-z][\w:-]*)/);
	if (!nameMatch) throw new Error(`${file}：无法解析标签名`);
	const tag = nameMatch[1];
	if (FORBIDDEN_TAGS.test(tag.toLowerCase())) {
		throw new Error(`${file}：含不支持元素 <${tag}>（渐变/裁剪/滤镜等无法统一为单色 currentColor）`);
	}
	return { tag, attrs: parseAttrs(inner.slice(nameMatch[0].length), file, tag), selfClosing };
}

function closeTag(stack, name, file) {
	const top = stack.pop();
	if (!top || top.tag !== name) throw new Error(`${file}：闭合标签 </${name}> 不匹配`);
}

function openTag(stack, body, file) {
	const { tag, attrs, selfClosing } = parseOpenTag(body, file);
	const node = { type: "element", tag, attrs, children: [] };
	stack.at(-1).children.push(node);
	if (!selfClosing) stack.push(node);
}

/** 解析 <svg> 内部为节点树；遇到注释剥离，遇到复杂元素/非法结构报错。 */
function parseContent(source, file) {
	const children = [];
	const stack = [{ tag: "#root", children }];
	const consumeNext = (i) => {
		const lt = source.indexOf("<", i);
		const text = lt === -1 ? source.slice(i) : source.slice(i, lt);
		if (text.trim()) stack.at(-1).children.push({ type: "text", value: text.trim() });
		if (lt === -1) return source.length;
		if (source.startsWith("<!--", lt)) return skipComment(source, lt, file);
		const gt = findTagEnd(source, lt, file);
		const body = source.slice(lt + 1, gt - 1);
		if (body.startsWith("/")) closeTag(stack, body.slice(1).trim(), file);
		else openTag(stack, body, file);
		return gt;
	};
	let i = 0;
	while (i < source.length) i = consumeNext(i);
	if (stack.length > 1) throw new Error(`${file}：存在未闭合标签`);
	return children;
}

function normalizeStyleAttr(value, file, tag) {
	const entries = value
		.split(";")
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry) => {
			const idx = entry.indexOf(":");
			if (idx === -1) throw new Error(`${file} <${tag}>：style 项无法解析（${entry}）`);
			const key = entry.slice(0, idx).trim();
			const raw = entry.slice(idx + 1).trim();
			if (!COLOR_ATTR.test(key)) return `${key}:${raw}`;
			return `${key}:${normalizeColorValue(raw, file, tag, `style ${key}`)}`;
		});
	return entries.join(";");
}

function normalizeColorValue(value, file, tag, where) {
	if (value === "" || value === "none" || value === "currentColor" || value === "inherit") return value;
	if (value.includes("url(")) {
		throw new Error(`${file} <${tag}>：${where} 引用渐变/图案（url(...)），无法统一为单色 currentColor`);
	}
	if (!COLOR_VALUE.test(value)) {
		throw new Error(`${file} <${tag}>：${where}="${value}" 不是可识别的颜色值`);
	}
	return "currentColor";
}

/** 归一化单个元素属性：颜色 → currentColor，剥离 class/id，style 内颜色改写。 */
function normalizeElementAttrs(attrs, file, tag, stripPattern) {
	const normalized = [];
	for (const [name, value] of attrs) {
		if (stripPattern.test(name)) continue;
		if (COLOR_ATTR.test(name)) {
			normalized.push([name, normalizeColorValue(value, file, tag, name)]);
		} else if (name === "style") {
			normalized.push([name, normalizeStyleAttr(value, file, tag)]);
		} else {
			normalized.push([name, value]);
		}
	}
	return normalized;
}

/** 解析并归一化一个 SVG 源文件。 */
export function normalizeIcon(fileName, source) {
	const file = `scripts/kit/icons/${fileName}`;
	let body = source.trim();
	if (body.startsWith("<?xml")) {
		const end = body.indexOf("?>");
		if (end === -1) throw new Error(`${file}：XML 声明未闭合`);
		body = body.slice(end + 2).trim();
	}
	const rootMatch = body.match(/^<svg\b([^>]*)>([\s\S]*)<\/svg>$/);
	if (!rootMatch) throw new Error(`${file}：不是单根 <svg> 文档`);
	const rootAttrs = normalizeElementAttrs(parseAttrs(rootMatch[1], file, "svg"), file, "svg", STRIP_ROOT_ATTRS);
	const viewBox = rootAttrs.find(([name]) => name === "viewBox")?.[1];
	if (!viewBox) throw new Error(`${file}：根节点缺 viewBox，无法按 props 缩放`);
	const children = parseContent(rootMatch[2], file);
	const walk = (nodes) =>
		nodes.map((node) => {
			if (node.type === "text") return node;
			return {
				...node,
				attrs: normalizeElementAttrs(node.attrs, file, node.tag, STRIP_CHILD_ATTRS),
				children: walk(node.children),
			};
		});
	return { name: pascalIconName(fileName), viewBox, rootAttrs, children: walk(children) };
}

export function collectIcons() {
	if (!existsSync(iconsSourceDir)) return [];
	return readdirSync(iconsSourceDir)
		.filter((name) => name.endsWith(".svg"))
		.sort()
		.map((name) => normalizeIcon(name, readFileSync(join(iconsSourceDir, name), "utf8")));
}

function jsxAttrName(name, file, tag) {
	const mapped = JSX_ATTR_NAMES.get(name);
	if (!mapped) throw new Error(`${file} <${tag}>：属性 ${name} 未收录 JSX 映射，请在 gen-icons.mjs 中补充`);
	return mapped;
}

/** 与 biome.json 对齐（lineWidth 120、tab 计 2 列）：行宽装得下时叶元素折叠成单行，
 * 否则门禁 lint 的 formatter 会与生成物逐字节比对互相矛盾。 */
const LINE_WIDTH_COLS = 120;
const TAB_COLS = 2;

function renderJsxNodes(nodes, indent, file) {
	const lines = [];
	for (const node of nodes) {
		if (node.type === "text") {
			if (/["{}<>&]/.test(node.value)) throw new Error(`${file}：文本节点含 JSX 特殊字符，请改用图形元素`);
			lines.push(`${indent}${node.value}`);
			continue;
		}
		const inlineAttrs = node.attrs.map(([name, value]) => `${jsxAttrName(name, file, node.tag)}="${value}"`).join(" ");
		const indentCols = indent.length * TAB_COLS;
		if (node.attrs.length === 0) {
			lines.push(`${indent}<${node.tag} />`);
		} else if (indentCols + `<${node.tag} ${inlineAttrs} />`.length <= LINE_WIDTH_COLS) {
			lines.push(`${indent}<${node.tag} ${inlineAttrs} />`);
		} else {
			const attrs = node.attrs.map(([name, value]) => `${indent}\t${jsxAttrName(name, file, node.tag)}="${value}"`);
			lines.push(`${indent}<${node.tag}`, ...attrs, `${indent}/>`);
		}
		if (node.children.length > 0) {
			// 有子节点的元素由调用方展开起止标签，此处仅处理叶子。
			throw new Error(`${file} <${node.tag}>：暂不支持 JSX 嵌套子元素（图标源保持单层即可）`);
		}
	}
	return lines;
}

function renderReact(icons) {
	const lines = [
		"// 由 `pnpm gen:icons` 从 scripts/kit/icons/*.svg 生成，勿手改；调整图标请改源文件后重新生成。",
		'import type { SVGProps } from "react";',
		"",
		"export type IconProps = SVGProps<SVGSVGElement> & {",
		"\t/** 图标边长（px 或任意 CSS 长度），默认 16。 */",
		"\tsize?: number | string;",
		"\t/** 图标颜色（任意 CSS color 值），默认继承父级文字色。 */",
		"\tcolor?: string;",
		"};",
	];
	for (const icon of icons) {
		const file = `scripts/kit/icons/${icon.name}`;
		const rootPresentation = icon.rootAttrs
			.filter(([name]) => name !== "viewBox")
			.map(([name, value]) => `\t\t\t${jsxAttrName(name, file, "svg")}="${value}"`);
		lines.push(
			"",
			`export function ${icon.name}({ size = ${DEFAULT_SIZE}, color, style, ...rest }: IconProps) {`,
			"\treturn (",
			"\t\t<svg",
			`\t\t\tviewBox="${icon.viewBox}"`,
			"\t\t\twidth={size}",
			"\t\t\theight={size}",
			...rootPresentation,
			'\t\t\taria-hidden="true"',
			'\t\t\tfocusable="false"',
			"\t\t\tstyle={color ? { color, ...style } : style}",
			"\t\t\t{...rest}",
			"\t\t>",
			...renderJsxNodes(icon.children, "\t\t\t", file),
			"\t\t</svg>",
			"\t);",
			"}",
		);
	}
	return `${lines.join("\n")}\n`;
}

function vueKey(name) {
	return /^[A-Za-z_$][\w$]*$/.test(name) ? name : `"${name}"`;
}

function renderVueNodes(nodes, indent, file) {
	const lines = [];
	for (const node of nodes) {
		if (node.type === "text") throw new Error(`${file}：Vue 渲染暂不支持文本节点`);
		const entries = node.attrs.map(([name, value]) => `${indent}\t${vueKey(name)}: "${value}",`);
		if (entries.length === 0) {
			lines.push(`${indent}h("${node.tag}"),`);
		} else {
			lines.push(`${indent}h("${node.tag}", {`, ...entries, `${indent}}),`);
		}
	}
	return lines;
}

function renderVue(icons) {
	const lines = [
		"// 由 `pnpm gen:icons` 从 scripts/kit/icons/*.svg 生成，勿手改；调整图标请改源文件后重新生成。",
		'import { defineComponent, h, type PropType } from "vue";',
		"",
		"export interface IconProps {",
		"\t/** 图标边长（px 或任意 CSS 长度），默认 16。 */",
		"\tsize?: number | string;",
		"\t/** 图标颜色（任意 CSS color 值），默认继承父级文字色。 */",
		"\tcolor?: string;",
		"}",
		"",
		"const iconProps = {",
		`\tsize: { type: [Number, String] as PropType<number | string>, default: ${DEFAULT_SIZE} },`,
		"\tcolor: { type: String as PropType<string | undefined>, default: undefined },",
		"} as const;",
	];
	for (const icon of icons) {
		const file = `scripts/kit/icons/${icon.name}`;
		const rootPresentation = icon.rootAttrs
			.filter(([name]) => name !== "viewBox")
			.map(([name, value]) => `\t\t\t\t\t${vueKey(name)}: "${value}",`);
		const children = renderVueNodes(icon.children, "\t\t\t\t\t", file);
		lines.push(
			"",
			`export const ${icon.name} = defineComponent({`,
			`\tname: "${icon.name}",`,
			"\tprops: iconProps,",
			"\tsetup(props) {",
			"\t\treturn () =>",
			"\t\t\th(",
			'\t\t\t\t"svg",',
			"\t\t\t\t{",
			`\t\t\t\t\tviewBox: "${icon.viewBox}",`,
			"\t\t\t\t\twidth: props.size,",
			"\t\t\t\t\theight: props.size,",
			...rootPresentation,
			'\t\t\t\t\t"aria-hidden": "true",',
			'\t\t\t\t\tfocusable: "false",',
			"\t\t\t\t\tstyle: props.color ? { color: props.color } : undefined,",
			"\t\t\t\t},",
			"\t\t\t\t[",
			...children,
			"\t\t\t\t],",
			"\t\t\t);",
			"\t},",
			"});",
		);
	}
	return `${lines.join("\n")}\n`;
}

/** 生成两侧图标模块；write=false 时只比对磁盘内容，返回漂移文件列表。 */
export function syncIcons({ write }) {
	const icons = collectIcons();
	const changed = [];
	for (const { file, framework } of outputs) {
		const text = framework === "react" ? renderReact(icons) : renderVue(icons);
		const current = existsSync(file) ? readFileSync(file, "utf8") : null;
		if (current !== text) changed.push(file);
		if (write && current !== text) {
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
		}
	}
	return { icons: icons.length, changed };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const check = process.argv.includes("--check");
	try {
		const result = syncIcons({ write: !check });
		if (check) {
			if (result.changed.length > 0) {
				console.error(`✕ 图标生成物漂移：\n- ${result.changed.join("\n- ")}`);
				console.error("运行 pnpm gen:icons 重新生成。");
				process.exitCode = 1;
			} else {
				console.log(`✓ 图标生成物一致（${result.icons} 个图标）`);
			}
		} else {
			console.log(`已生成 ${result.icons} 个图标组件（chat-ui React + chat-ui-vue Vue）`);
		}
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
