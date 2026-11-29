import { common, createLowlight } from "lowlight";
import { type ReactNode, useMemo, useState } from "react";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import codeHighlighterStrings, { type CodeHighlighterStrings } from "./strings.ts";

export interface CodeHighlighterProps {
	children: string;
	lang?: string;
	header?: ReactNode | (() => ReactNode);
	copyable?: boolean;
	showLineNumbers?: boolean;
	className?: string;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<CodeHighlighterStrings>;
}

const highlighter = createLowlight(common);
// 长输出保留全文与复制，避免在流式更新时同步创建大量语法节点。
const maxHighlightLength = 50_000;
type HighlightNode = ReturnType<typeof highlighter.highlight>["children"][number];

function tokenClass(names: unknown): string | undefined {
	if (!Array.isArray(names)) return undefined;
	if (names.some((name) => /comment|quote/.test(String(name)))) return "text-[var(--kit-fg-muted)] italic";
	if (names.some((name) => /string|regexp|addition/.test(String(name)))) return "text-[var(--kit-code-string)]";
	if (names.some((name) => /deletion/.test(String(name)))) return "text-[var(--kit-danger)]";
	if (names.some((name) => /keyword|selector|title|name|built_in/.test(String(name)))) {
		return "text-[var(--kit-code-keyword)]";
	}
	if (names.some((name) => /number|literal|attr|symbol|meta/.test(String(name)))) {
		return "text-[var(--kit-code-number)]";
	}
	return undefined;
}

function renderTokens(nodes: HighlightNode[]): ReactNode {
	return nodes.map((node, index) => {
		if (node.type === "text") return node.value;
		if (node.type !== "element") return null;
		return (
			<span key={index} className={tokenClass(node.properties.className)}>
				{renderTokens(node.children)}
			</span>
		);
	});
}

/** 只渲染语法树与原文；未知语言保留为纯文本，不执行代码或插入 HTML。 */
export function CodeHighlighter({
	children,
	lang,
	header,
	copyable = true,
	showLineNumbers = false,
	className,
	strings: stringsOverride,
}: CodeHighlighterProps) {
	const strings = resolveStrings(codeHighlighterStrings, useKitLocale(), stringsOverride);
	const language = lang?.trim().toLowerCase() || "text";
	const highlighted = useMemo(() => {
		if (children.length > maxHighlightLength || !highlighter.registered(language)) return children;
		try {
			return renderTokens(highlighter.highlight(language, children).children);
		} catch {
			return children;
		}
	}, [children, language]);
	const title = typeof header === "function" ? header() : header;
	const label = title ?? language;
	const lineCount = children.split("\n").length;
	// header=false 的内嵌场景（工具输出、mermaid 源码）保持原平铺样式；消息代码块用设计稿 322:20890 的卡片样式。
	const embedded = title === false;
	const [copyState, setCopyState] = useState<"" | "success" | "error">("");
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(children);
			setCopyState("success");
		} catch {
			setCopyState("error");
		}
	};

	return (
		<section
			data-code-highlighter
			aria-label={strings.blockAria}
			className={`my-2 min-w-0 overflow-hidden text-[var(--kit-fg)] ${
				embedded
					? "rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-bg-subtle)]"
					: "rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)]"
			} ${className ?? ""}`}
		>
			{title !== false && (
				<div className="flex min-h-12 items-center justify-between gap-2 py-2 pr-2 pl-5">
					<div className="flex min-w-0 items-center gap-2">
						<svg
							aria-hidden
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
							strokeLinejoin="round"
							className="size-4 shrink-0 text-[var(--kit-fg)]"
						>
							<path d="M10 12.5 8 15l2 2.5" />
							<path d="m14 12.5 2 2.5-2 2.5" />
							<path d="M14 2v4a2 2 0 0 0 2 2h4" />
							<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" />
						</svg>
						<span
							className="min-w-0 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)]"
							title={typeof label === "string" ? label : undefined}
						>
							{label}
						</span>
					</div>
					{copyable && (
						<button
							type="button"
							aria-label={strings.copyCode}
							onClick={() => void copy()}
							className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--kit-fg)] transition-colors hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
						>
							<svg
								aria-hidden
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
								strokeLinejoin="round"
								className="size-4"
							>
								<rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
								<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
							</svg>
						</button>
					)}
					<span role="status" className="sr-only">
						{copyState === "success" ? "✓" : copyState === "error" ? "×" : ""}
					</span>
				</div>
			)}
			{/* biome-ignore lint/a11y/useSemanticElements: 保留预格式文本容器，同时将实际滚动区命名为代码内容。 */}
			<pre
				role="region"
				aria-label={strings.contentAria}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: 代码的横向滚动区需要接收键盘焦点，让方向键可访问长行末尾。
				tabIndex={0}
				className={`m-0 flex overflow-x-auto rounded-none border-0 font-mono text-[length:var(--kit-text-base)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] ${
					embedded ? "p-3 leading-6" : "pt-3 px-5 pb-5 leading-[var(--kit-leading-caption)]"
				}`}
			>
				{showLineNumbers && (
					<span aria-hidden="true" className="shrink-0 select-none pr-2.5 text-right text-[var(--kit-fg-muted)]">
						{Array.from({ length: lineCount }, (_, index) => index + 1).join("\n")}
					</span>
				)}
				<code
					className="block min-w-0 flex-1 whitespace-pre rounded-none border-0 bg-transparent p-0 text-inherit"
					data-language={language}
				>
					{highlighted}
				</code>
			</pre>
		</section>
	);
}
