import { type ComponentPropsWithoutRef, createContext, type MouseEvent, useContext } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { CodeHighlighter } from "../code-highlighter/index.tsx";
import { useKitStrings } from "../kit-i18n/index.ts";
import { Mermaid } from "../mermaid/index.tsx";
import markdownStrings from "./strings.ts";
import { MarkdownTableCard } from "./table-card.tsx";
import { MarkdownTableCell } from "./table-cell.tsx";

function hasClosingFence(source: string, quoted: boolean) {
	const lines = source.split(/\r?\n/);
	const opening = lines[0]?.match(/^\s*(`{3,}|~{3,})/);
	const lastLine = quoted ? lines.at(-1)?.replace(/^(?:\s*>\s*)+/, "") : lines.at(-1);
	const closing = lastLine?.match(/^\s*(`{3,}|~{3,})\s*$/);
	return Boolean(
		lines.length > 1 &&
			opening &&
			closing &&
			opening[1]?.[0] === closing[1]?.[0] &&
			closing[1]!.length >= opening[1]!.length,
	);
}

// 原文随每个 Markdown 实例更新；renderer 本身保持稳定，避免重挂载图表并丢失用户选择。
const MarkdownSource = createContext("");

function MarkdownPre({ node, children }: ComponentPropsWithoutRef<"pre"> & ExtraProps) {
	const markdown = useContext(MarkdownSource);
	const code = node?.children.find((child) => child.type === "element" && child.tagName === "code");
	if (code?.type !== "element") return <pre>{children}</pre>;
	const classes = code.properties.className;
	const lang = Array.isArray(classes)
		? classes
				.map(String)
				.find((name) => name.startsWith("language-"))
				?.slice(9)
		: undefined;
	const value = code.children
		.map((child) => (child.type === "text" ? child.value : ""))
		.join("")
		.replace(/\n$/, "");
	if (lang?.toLowerCase() !== "mermaid") return <CodeHighlighter lang={lang}>{value}</CodeHighlighter>;
	const start = node?.position?.start.offset ?? 0;
	const source = markdown.slice(start, node?.position?.end.offset);
	const linePrefix = markdown.slice(markdown.lastIndexOf("\n", start - 1) + 1, start);
	return <Mermaid streaming={!hasClosingFence(source, linePrefix.includes(">"))}>{value}</Mermaid>;
}

/** default 变体：kit 既有公开形态，样式不动。 */
const defaultComponents: Components = {
	pre: MarkdownPre,
	code: ({ node, ...props }) => (
		<code
			{...props}
			className="rounded-[var(--kit-radius-xs)] bg-[var(--kit-bg-subtle)] px-1 py-0.5 font-mono text-[length:var(--kit-text-base)] [overflow-wrap:anywhere]"
		/>
	),
	h1: ({ node, ...props }) => (
		<h1 {...props} className="mt-8 mb-4 text-[length:var(--kit-text-prose-title)] font-semibold leading-snug" />
	),
	h2: ({ node, ...props }) => (
		<h2 {...props} className="mt-6 mb-3 text-[length:var(--kit-text-prose-heading)] font-semibold leading-snug" />
	),
	h3: ({ node, ...props }) => (
		<h3 {...props} className="mt-5 mb-2 text-[length:var(--kit-text-prose-subheading)] font-semibold leading-snug" />
	),
	h4: ({ node, ...props }) => (
		<h4 {...props} className="mt-4 mb-2 text-[length:var(--kit-text-heading)] font-semibold leading-snug" />
	),
	h5: ({ node, ...props }) => <h5 {...props} className="mt-4 mb-2 font-semibold" />,
	h6: ({ node, ...props }) => <h6 {...props} className="mt-4 mb-2 font-semibold text-[var(--kit-fg-muted)]" />,
	strong: ({ node, ...props }) => <strong {...props} className="font-semibold" />,
	a: ({ node, ...props }) => (
		<a
			{...props}
			className="rounded-[var(--kit-radius-xs)] text-[var(--kit-accent)] underline decoration-[var(--kit-border)] underline-offset-4 [overflow-wrap:anywhere] hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
			target="_blank"
			rel="noreferrer noopener"
		/>
	),
	blockquote: ({ node, ...props }) => (
		<blockquote
			{...props}
			className="my-4 border-l-2 border-[var(--kit-border)] pl-4 text-[var(--kit-fg-muted)] [&>:first-child]:mt-0 [&>:last-child]:mb-0"
		/>
	),
	hr: ({ node, ...props }) => <hr {...props} className="my-6 border-0 border-t border-[var(--kit-border-subtle)]" />,
	table: ({ node, ...props }) => (
		<section
			aria-label={useKitStrings(markdownStrings).table}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: 横向滚动区域需要接收键盘焦点，让方向键可访问屏幕外的列。
			tabIndex={0}
			className="my-4 max-w-full overflow-x-auto rounded-[var(--kit-radius-sm)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
		>
			<table {...props} className="w-max min-w-full border-collapse text-[length:var(--kit-text-label)]" />
		</section>
	),
	th: ({ node, ...props }) => (
		<th
			{...props}
			className="border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 py-2 text-left font-semibold"
		/>
	),
	td: ({ node, ...props }) => <td {...props} className="border border-[var(--kit-border)] px-3 py-2 align-top" />,
	p: ({ node, ...props }) => <p {...props} className="my-3 leading-[var(--kit-leading-body)]" />,
	ul: ({ node, className, ...props }) => (
		<ul {...props} className={`my-3 list-disc space-y-1 pl-6 marker:text-[var(--kit-fg-muted)] ${className ?? ""}`} />
	),
	ol: ({ node, className, ...props }) => (
		<ol
			{...props}
			className={`my-3 list-decimal space-y-1 pl-6 marker:text-[var(--kit-fg-muted)] ${className ?? ""}`}
		/>
	),
	li: ({ node, className, ...props }) => (
		<li
			{...props}
			className={`pl-1 [&>ol]:my-2 [&>ul]:my-2 [&>p]:my-2 [&.task-list-item]:list-none [&>input[type=checkbox]]:mr-2 [&>input[type=checkbox]]:accent-[var(--kit-accent)] ${className ?? ""}`}
		/>
	),
};

/** prose 变体：模型体验正文排版。块间 12px、正文 14/22、左 8 右 32 缩进、行内 code 13/20
 * 6% 底（点击复制）、链接语义色、表格卡片。 */
const proseComponents: Components = {
	...defaultComponents,
	code: ({ node, ...props }) => (
		<code
			{...props}
			className="cursor-pointer rounded-[var(--kit-radius-xs)] bg-[var(--kit-fill-subtle)] px-1.5 py-0.5 font-mono text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] transition-colors [overflow-wrap:anywhere] hover:bg-[var(--kit-fill-muted)]"
		/>
	),
	a: ({ node, ...props }) => (
		<a
			{...props}
			className="rounded-[var(--kit-radius-xs)] text-[var(--kit-link)] [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
			target="_blank"
			rel="noreferrer noopener"
		/>
	),
	blockquote: ({ node, ...props }) => (
		<blockquote
			{...props}
			className="m-0 border-l-4 border-[var(--kit-border)] py-0 pl-3 pr-8 text-[var(--kit-fg-muted)]"
		/>
	),
	hr: ({ node, ...props }) => <hr {...props} className="m-0 ml-2 mr-8 border-0 border-t border-[var(--kit-border)]" />,
	img: ({ node, ...props }) => (
		// biome-ignore lint/a11y/useAltText: alt 由 hast 属性经 props 透传，静态分析不可见。
		<img {...props} className="m-0 h-auto max-w-full" />
	),
	table: ({ children }) => <MarkdownTableCard>{children}</MarkdownTableCard>,
	th: ({ node, ...props }) => (
		<th
			{...props}
			className="border-t border-l border-[var(--kit-border)] align-middle font-medium whitespace-nowrap first:border-l-0"
		/>
	),
	td: MarkdownTableCell,
	p: ({ node, ...props }) => <p {...props} className="m-0 pl-2 pr-8" />,
	h1: ({ node, ...props }) => (
		<h1 {...props} className="m-0 pl-2 pr-8 text-[length:var(--kit-text-heading)] font-medium leading-[24px]" />
	),
	h2: ({ node, ...props }) => (
		<h2 {...props} className="m-0 pl-2 pr-8 text-[length:var(--kit-text-heading)] font-medium leading-[24px]" />
	),
	h3: ({ node, ...props }) => (
		<h3
			{...props}
			className="m-0 pl-2 pr-8 text-[length:var(--kit-text-base)] font-medium leading-[var(--kit-leading-label)]"
		/>
	),
	h4: ({ node, ...props }) => (
		<h4
			{...props}
			className="m-0 pl-2 pr-8 text-[length:var(--kit-text-base)] font-medium leading-[var(--kit-leading-label)]"
		/>
	),
	h5: ({ node, ...props }) => (
		<h5
			{...props}
			className="m-0 pl-2 pr-8 text-[length:var(--kit-text-base)] font-medium leading-[var(--kit-leading-label)]"
		/>
	),
	h6: ({ node, ...props }) => (
		<h6
			{...props}
			className="m-0 pl-2 pr-8 text-[length:var(--kit-text-base)] font-medium leading-[var(--kit-leading-label)]"
		/>
	),
	strong: ({ node, ...props }) => <strong {...props} className="font-medium" />,
	ul: ({ node, className, ...props }) => (
		<ul
			{...props}
			className={`m-0 flex list-disc flex-col gap-1 pl-[26px] pr-2 marker:text-[var(--kit-fg-muted)] ${className ?? ""}`}
		/>
	),
	ol: ({ node, className, ...props }) => (
		<ol
			{...props}
			className={`m-0 flex list-decimal flex-col gap-1 pl-[26px] pr-2 marker:text-[var(--kit-fg-muted)] ${className ?? ""}`}
		/>
	),
	li: ({ node, className, ...props }) => (
		<li
			{...props}
			className={`m-0 p-0 pl-1 [&>ol]:mt-1 [&>p]:m-0 [&>ul]:mt-1 [&.task-list-item]:list-none [&>input[type=checkbox]]:mr-2 [&>input[type=checkbox]]:accent-[var(--kit-accent)] ${className ?? ""}`}
		/>
	),
};

/** thinking 变体：bfal 深度思考区。13/20 secondary、块间无 gap、首个 H2 后画分隔线、表格为裸表。 */
const thinkingComponents: Components = {
	...proseComponents,
	table: ({ children }) => <MarkdownTableCard bare>{children}</MarkdownTableCard>,
	blockquote: ({ node, ...props }) => (
		<blockquote {...props} className="m-0 border-l-4 border-[var(--kit-border)] py-0 pl-3 text-[var(--kit-fg-muted)]" />
	),
	hr: ({ node, ...props }) => <hr {...props} className="m-0 my-2 border-0 border-t border-[var(--kit-border)]" />,
	p: ({ node, ...props }) => (
		<p
			{...props}
			className="m-0 py-0.5 text-[length:var(--kit-text-label)] font-normal leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]"
		/>
	),
	h1: ({ node, ...props }) => (
		<h1
			{...props}
			className="m-0 py-0.5 text-[length:var(--kit-text-label)] font-normal leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]"
		/>
	),
	h2: ({ node, ...props }) => (
		<h2
			{...props}
			className="m-0 py-0.5 text-[length:var(--kit-text-label)] font-normal leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]"
		/>
	),
	h3: ({ node, ...props }) => (
		<h3
			{...props}
			className="m-0 py-0.5 text-[length:var(--kit-text-label)] font-normal leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]"
		/>
	),
	h4: ({ node, ...props }) => (
		<h4
			{...props}
			className="m-0 py-0.5 text-[length:var(--kit-text-label)] font-normal leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]"
		/>
	),
	h5: ({ node, ...props }) => (
		<h5
			{...props}
			className="m-0 py-0.5 text-[length:var(--kit-text-label)] font-normal leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]"
		/>
	),
	h6: ({ node, ...props }) => (
		<h6
			{...props}
			className="m-0 py-0.5 text-[length:var(--kit-text-label)] font-normal leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]"
		/>
	),
	ul: ({ node, className, ...props }) => (
		<ul
			{...props}
			className={`m-0 flex list-disc flex-col gap-0.5 pl-[26px] marker:text-[var(--kit-fg-muted)] [&>li]:py-0.5 ${className ?? ""}`}
		/>
	),
	ol: ({ node, className, ...props }) => (
		<ol
			{...props}
			className={`m-0 flex list-decimal flex-col gap-0.5 pl-[26px] marker:text-[var(--kit-fg-muted)] ${className ?? ""}`}
		/>
	),
	li: ({ node, className, ...props }) => (
		<li
			{...props}
			className={`m-0 p-0 text-[length:var(--kit-text-label)] font-normal leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)] [&>ol]:m-0 [&>p]:m-0 [&>ul]:m-0 [&.task-list-item]:list-none [&>input[type=checkbox]]:mr-2 [&>input[type=checkbox]]:accent-[var(--kit-accent)] ${className ?? ""}`}
		/>
	),
};

export type MarkdownVariant = "default" | "prose" | "thinking";

const CONTAINER_CLASS: Record<MarkdownVariant, string> = {
	default:
		"min-w-0 text-[length:var(--kit-text-body)] leading-[var(--kit-leading-body)] [overflow-wrap:anywhere] [&>:first-child]:mt-0 [&>:last-child]:mb-0",
	prose:
		"flex min-w-0 flex-col gap-3 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere]",
	thinking:
		"flex min-w-0 flex-col text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)] [overflow-wrap:anywhere] [&>h2:not(:first-of-type)]:mt-2 [&>h2:not(:first-of-type)]:border-t [&>h2:not(:first-of-type)]:border-[var(--kit-border)] [&>h2:not(:first-of-type)]:pt-2.5",
};

const COMPONENTS_BY_VARIANT: Record<MarkdownVariant, Components> = {
	default: defaultComponents,
	prose: proseComponents,
	thinking: thinkingComponents,
};

// 行内 code 点击复制（模型体验稿语义：正文与思考区的行内代码点击即复制，代码块内不响应）。
// 键盘路径由文本本身可选中获得覆盖，点击复制是鼠标端的增强 affordance。
function copyInlineCode(event: MouseEvent<HTMLDivElement>) {
	const code = (event.target as HTMLElement).closest("code");
	if (!code || code.closest("pre")) return;
	const text = code.textContent ?? "";
	if (text) void navigator.clipboard?.writeText(text).catch(() => {});
}

/** Markdown 渲染：gfm + sanitize；代码和完整 Mermaid 围栏复用反馈组件。
 * variant：default 公开形态；prose 模型体验正文排版；thinking 模型体验深度思考区排版。 */
export function Markdown({ children, variant = "default" }: { children: string; variant?: MarkdownVariant }) {
	return (
		<MarkdownSource.Provider value={children}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: 行内代码点击复制挂在容器上做事件委托，键盘用户仍可通过选中文本复制。 */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: 同上，点击复制是鼠标端增强 affordance。 */}
			<div className={CONTAINER_CLASS[variant]} onClick={variant === "default" ? undefined : copyInlineCode}>
				<ReactMarkdown
					remarkPlugins={[remarkGfm]}
					rehypePlugins={[rehypeSanitize]}
					components={COMPONENTS_BY_VARIANT[variant]}
				>
					{children}
				</ReactMarkdown>
			</div>
		</MarkdownSource.Provider>
	);
}
