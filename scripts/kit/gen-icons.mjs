#!/usr/bin/env node
/**
 * 生成 React 与 Vue 的单色图标组件及彩色文件类型图标组件（共 4 个产物）。
 *
 * 源文件不入版本库（.gitignore）：scripts/kit/icons/*.svg、scripts/kit/file-icons/*.png
 * 只存在于本地磁盘。缺失源时从生成物反提——生成物自包含全部图标数据，Vue 侧保留
 * kebab-case 属性与值，是归一化 SVG 的近 1:1 投影；磁盘上的同名/新增源优先生效。
 *
 * 新增图标：把 SVG/PNG 放入对应源目录（目录可不存在，自行创建），运行 pnpm gen:icons，
 * 提交时只包含生成物。删除图标：先手工移除两侧生成物中的对应条目，再删本地源文件。
 *
 * 归一化：剥离根节点 width/height/xmlns/class/id，所有颜色统一为 currentColor
 * （fill="none"/stroke="none" 保留）；含 defs、渐变、image 等复杂元素的源文件直接报错。
 *
 * PNG 以 base64 data URI 编入模块（随包分发，宿主 bundler 零配置），文件名即类型键；
 * 非法 PNG 或超过体积上限直接报错；固定彩色不随主题变化，组件无 color prop。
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
const fileIconsSourceDir = join(scriptDir, "file-icons");
// 彩色文件类型图标内联体积上限：防超清截图类资产悄悄进包，源图超出先压缩。
const FILE_ICON_MAX_BYTES = 8 * 1024;
const outputs = [
	{ file: join(repoRoot, "packages/chat-ui/src/components/icons/index.tsx"), framework: "react" },
	{ file: join(repoRoot, "packages/chat-ui-vue/src/components/icons/index.ts"), framework: "vue" },
	{ file: join(repoRoot, "packages/chat-ui/src/components/file-icons/index.tsx"), framework: "react-file" },
	{ file: join(repoRoot, "packages/chat-ui-vue/src/components/file-icons/index.ts"), framework: "vue-file" },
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

/** Pascal 图标名还原为 kebab-case 源文件名（pascalIconName 的逆变换）。 */
function kebabIconName(iconName) {
	const kebab = iconName
		.replace(/Icon$/, "")
		.split(/(?=[A-Z])/)
		.map((part) => part.toLowerCase())
		.join("-");
	if (!/^[a-z][a-z0-9-]*$/.test(kebab) || pascalIconName(`${kebab}.svg`) !== iconName) {
		throw new Error(`无法把生成物图标名还原为 kebab-case 源文件名：${iconName}`);
	}
	return `${kebab}.svg`;
}

/** 重建归一化 SVG 源文本：单层叶子、单行元素；重新 normalize 后与反提前一致。 */
function renderIconSource({ viewBox, rootAttrs, children }) {
	const renderAttrs = (entries) => entries.map(([key, value]) => `${key}="${value}"`).join(" ");
	const leaves = children
		.map((node) => `\t<${node.tag}${node.attrs.length > 0 ? ` ${renderAttrs(node.attrs)}` : ""} />`)
		.join("\n");
	return `<svg ${renderAttrs([["viewBox", viewBox], ...rootAttrs])}>\n${leaves}\n</svg>\n`;
}

const VUE_ATTR_ENTRY = /^\t+"?(?<key>[A-Za-z_$][-A-Za-z0-9_:.$]*)"?: "(?<value>[^"\\]*)",$/;

/** 从 Vue 生成物逐行读取 `key: "value"` 属性（vueKey 可能加引号，键含连字符）。 */
function readVueAttr(lines, cursor, label) {
	const match = lines[cursor.i]?.match(VUE_ATTR_ENTRY);
	if (!match) throw new Error(`生成物结构异常：${label}行无法解析（${lines[cursor.i]}）`);
	cursor.i += 1;
	return [match.groups.key, match.groups.value];
}

/** 解析根属性区：viewBox 与展示属性，跳过生成器注入的 width/height 模板行。 */
function readVueRootProps(lines, cursor, name) {
	while (!/^\t+viewBox: "/.test(lines[cursor.i])) {
		if (lines[cursor.i]?.startsWith("\t\t\t\twidth: props.size,")) {
			throw new Error(`生成物结构异常：${name} 的根属性区缺 viewBox`);
		}
		cursor.i += 1;
	}
	const viewBox = lines[cursor.i]?.match(/^\t+viewBox: "([^"]*)",$/)?.[1];
	if (!viewBox) throw new Error(`生成物结构异常：${name} 的根属性区缺 viewBox`);
	cursor.i += 3;
	const rootAttrs = [];
	while (lines[cursor.i] !== '\t\t\t\t\t"aria-hidden": "true",') {
		rootAttrs.push(readVueAttr(lines, cursor, `${name} 根属性`));
	}
	return { viewBox, rootAttrs };
}

/** 解析子元素数组：单层叶子 h() 调用，直到数组闭合。 */
function readVueChildren(lines, cursor, name) {
	while (lines[cursor.i] !== "\t\t\t\t[") cursor.i += 1;
	cursor.i += 1;
	const children = [];
	while (!/^\t+\],\s*$/.test(lines[cursor.i])) {
		const leafOpen = lines[cursor.i]?.match(/^\t+h\("([A-Za-z][\w:-]*)"(?:, \{)?$/);
		if (!leafOpen) throw new Error(`生成物结构异常：${name} 子元素行无法解析（${lines[cursor.i]}）`);
		const node = { tag: leafOpen[1], attrs: [] };
		if (lines[cursor.i].endsWith(", {")) {
			cursor.i += 1;
			while (!/^\t+\}\),\s*$/.test(lines[cursor.i])) {
				node.attrs.push(readVueAttr(lines, cursor, `${name} 子元素属性`));
			}
		}
		children.push(node);
		cursor.i += 1;
	}
	cursor.i += 1;
	return children;
}

/** 从 Vue 单色图标生成物反提归一化 SVG 源：属性名与值原样保留。 */
export function extractIconSources(vueText) {
	const lines = vueText.split("\n");
	const sources = [];
	for (let i = 0; i < lines.length; i += 1) {
		const name = lines[i].match(/^export const (\w+) = defineComponent\(\{$/)?.[1];
		if (!name) continue;
		const cursor = { i };
		const { viewBox, rootAttrs } = readVueRootProps(lines, cursor, name);
		const children = readVueChildren(lines, cursor, name);
		sources.push({ fileName: kebabIconName(name), source: renderIconSource({ viewBox, rootAttrs, children }) });
	}
	return sources;
}

/** 从文件类型图标生成物反提 PNG 字节：解码 fileTypeIconUrls 的 base64 data URI。 */
export function extractFileIconSources(fileText) {
	const start = fileText.indexOf("export const fileTypeIconUrls");
	const end = fileText.indexOf("};", start);
	if (start === -1 || end === -1) throw new Error("文件类型图标生成物缺少 fileTypeIconUrls，无法反提源");
	return [
		...fileText
			.slice(start, end)
			.matchAll(/^\t"?(?<name>[a-z][a-z0-9-]*)"?: "data:image\/png;base64,(?<b64>[A-Za-z0-9+/=]+)",$/gm),
	].map((match) => ({ name: match.groups.name, bytes: Buffer.from(match.groups.b64, "base64") }));
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePngSource(name, bytes, origin) {
	if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) throw new Error(`${origin}：不是 PNG 文件`);
	if (bytes.length > FILE_ICON_MAX_BYTES) {
		throw new Error(`${origin}：${bytes.length} 字节超出 ${FILE_ICON_MAX_BYTES} 上限，请先压缩源图`);
	}
	return { name, dataUri: `data:image/png;base64,${bytes.toString("base64")}` };
}

/** 汇总单色图标源：产物反提打底，磁盘源叠加（同名覆盖、新增并入），按源文件名排序保持产物稳定。 */
export function collectIcons() {
	const byIcon = new Map();
	const vueText = readFileSync(outputs.find((output) => output.framework === "vue").file, "utf8");
	for (const { fileName, source } of extractIconSources(vueText)) {
		const icon = normalizeIcon(fileName, source);
		byIcon.set(icon.name, icon);
	}
	if (existsSync(iconsSourceDir)) {
		for (const name of readdirSync(iconsSourceDir)
			.filter((item) => item.endsWith(".svg"))
			.sort()) {
			const icon = normalizeIcon(name, readFileSync(join(iconsSourceDir, name), "utf8"));
			byIcon.set(icon.name, icon);
		}
	}
	return [...byIcon.values()].sort((a, b) => {
		const ka = kebabIconName(a.name);
		const kb = kebabIconName(b.name);
		return ka < kb ? -1 : ka > kb ? 1 : 0;
	});
}

/** 汇总彩色文件类型图标源：产物反提打底，磁盘源叠加（同名覆盖、新增并入），文件名即类型键。 */
export function collectFileIcons() {
	const byName = new Map();
	const fileText = readFileSync(outputs.find((output) => output.framework === "vue-file").file, "utf8");
	for (const { name, bytes } of extractFileIconSources(fileText)) {
		byName.set(name, decodePngSource(name, bytes, `生成物反提 ${name}`));
	}
	if (existsSync(fileIconsSourceDir)) {
		for (const name of readdirSync(fileIconsSourceDir)
			.filter((item) => item.endsWith(".png"))
			.sort()) {
			if (!/^[a-z][a-z0-9-]*\.png$/.test(name)) {
				throw new Error(`文件类型图标名须为 kebab-case：${name}`);
			}
			const bytes = readFileSync(join(fileIconsSourceDir, name));
			byName.set(
				name.replace(/\.png$/, ""),
				decodePngSource(name.replace(/\.png$/, ""), bytes, `scripts/kit/file-icons/${name}`),
			);
		}
	}
	return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 类型名联合：单行装得下时保持一行；否则 biome 多行形态的 leading-pipe 缩进列表（无行尾空格）。 */
function renderFileTypeUnion(names) {
	const single = names.map((name) => `"${name}"`).join(" | ");
	if (`export type FileTypeIconName = ${single};`.length <= LINE_WIDTH_COLS) {
		return ` ${single}`;
	}
	return `\n${names.map((name) => `\t| "${name}"`).join("\n")}`;
}

/** 地址表条目恒单行：file-icons 生成物已在 biome.json 关闭 formatter，数据行不做行宽折行。 */
function renderUrlEntries(fileIcons) {
	return fileIcons.map((icon) => `\t${icon.name}: "${icon.dataUri}",`);
}

const FILE_TYPE_DOC_LINES = [
	"/** 彩色文件类型图标地址表：源 PNG 以 base64 data URI 内联，随包分发，宿主 bundler 零配置。 */",
];

function renderReactFileIcons(fileIcons) {
	const union = renderFileTypeUnion(fileIcons.map((icon) => icon.name));
	return `${[
		"// 由 `pnpm gen:icons` 生成，勿手改；新增图标：把源 PNG 放入 scripts/kit/file-icons/（源不入库）后运行 pnpm gen:icons。",
		'import type { CSSProperties } from "react";',
		"",
		`export type FileTypeIconName =${union};`,
		"",
		...FILE_TYPE_DOC_LINES,
		"export const fileTypeIconUrls: Record<FileTypeIconName, string> = {",
		...renderUrlEntries(fileIcons),
		"};",
		"",
		"export interface FileTypeIconProps {",
		"\t/** 文件类型键（见 scripts/kit/file-icons/ 源文件名）。 */",
		"\ttype: FileTypeIconName;",
		"\t/** 图标边长（px 或任意 CSS 长度），默认 16。 */",
		"\tsize?: number | string;",
		"\tclassName?: string;",
		"\tstyle?: CSSProperties;",
		"}",
		"",
		"/** 彩色固定色，不随主题变化（无 color prop）；装饰语义默认 aria-hidden，需要语义时调用方提供可访问名。 */",
		"export function FileTypeIcon({ type, size = 16, className, style }: FileTypeIconProps) {",
		"\treturn (",
		"\t\t<img",
		"\t\t\tsrc={fileTypeIconUrls[type]}",
		"\t\t\twidth={size}",
		"\t\t\theight={size}",
		'\t\t\talt=""',
		'\t\t\taria-hidden="true"',
		"\t\t\tdraggable={false}",
		"\t\t\tclassName={className}",
		"\t\t\tstyle={style}",
		"\t\t/>",
		"\t);",
		"}",
	].join("\n")}\n`;
}

function renderVueFileIcons(fileIcons) {
	const union = renderFileTypeUnion(fileIcons.map((icon) => icon.name));
	return `${[
		"// 由 `pnpm gen:icons` 生成，勿手改；新增图标：把源 PNG 放入 scripts/kit/file-icons/（源不入库）后运行 pnpm gen:icons。",
		'import { defineComponent, h, type PropType } from "vue";',
		"",
		`export type FileTypeIconName =${union};`,
		"",
		...FILE_TYPE_DOC_LINES,
		"export const fileTypeIconUrls: Record<FileTypeIconName, string> = {",
		...renderUrlEntries(fileIcons),
		"};",
		"",
		"/** 彩色固定色，不随主题变化（无 color prop）；装饰语义默认 aria-hidden，需要语义时调用方提供可访问名。 */",
		"export const FileTypeIcon = defineComponent({",
		'\tname: "FileTypeIcon",',
		"\tprops: {",
		"\t\ttype: { type: String as PropType<FileTypeIconName>, required: true },",
		"\t\tsize: { type: [Number, String] as PropType<number | string>, default: 16 },",
		"\t},",
		"\tsetup(props) {",
		"\t\treturn () =>",
		'\t\t\th("img", {',
		"\t\t\t\tsrc: fileTypeIconUrls[props.type],",
		"\t\t\t\twidth: props.size,",
		"\t\t\t\theight: props.size,",
		'\t\t\t\talt: "",',
		'\t\t\t\t"aria-hidden": "true",',
		"\t\t\t\tdraggable: false,",
		"\t\t\t});",
		"\t},",
		"});",
	].join("\n")}\n`;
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
		"// 由 `pnpm gen:icons` 生成，勿手改；新增图标：把源 SVG 放入 scripts/kit/icons/（源不入库）后运行 pnpm gen:icons。",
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
		"// 由 `pnpm gen:icons` 生成，勿手改；新增图标：把源 SVG 放入 scripts/kit/icons/（源不入库）后运行 pnpm gen:icons。",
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
	const fileIcons = collectFileIcons();
	const renders = {
		react: () => renderReact(icons),
		vue: () => renderVue(icons),
		"react-file": () => renderReactFileIcons(fileIcons),
		"vue-file": () => renderVueFileIcons(fileIcons),
	};
	const changed = [];
	for (const { file, framework } of outputs) {
		const text = renders[framework]();
		const current = existsSync(file) ? readFileSync(file, "utf8") : null;
		if (current !== text) changed.push(file);
		if (write && current !== text) {
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
		}
	}
	return { icons: icons.length, fileIcons: fileIcons.length, changed };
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
				console.log(`✓ 图标生成物一致（${result.icons} 个单色图标 + ${result.fileIcons} 个文件类型图标）`);
			}
		} else {
			console.log(
				`已生成 ${result.icons} 个单色图标 + ${result.fileIcons} 个文件类型图标（chat-ui React + chat-ui-vue Vue）`,
			);
		}
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
