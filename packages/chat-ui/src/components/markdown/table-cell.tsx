import { type ComponentPropsWithoutRef, useLayoutEffect, useRef } from "react";
import type { ExtraProps } from "react-markdown";
import { Tooltip } from "../tooltip/index.tsx";

/**
 * 设计：多行正文最小宽 200px。200 - 左右 padding 32 = 168，按 14px 中文约 12 字，
 * 超过这个量的文本在 200px 内必然折行，才给 min-width；短文本不占宽，避免把短列撑大。
 */
const LONG_TEXT_THRESHOLD = 12;

/** 中文按 1 字宽、其它字符按半字宽估算，避免英文短句被误判为长文本。 */
function estimateTextWidth(text: string) {
	let width = 0;
	for (const ch of text) width += ch.charCodeAt(0) > 0x2e80 ? 1 : 0.5;
	return width;
}

/** react-markdown 传入的 hast 节点最小结构；取单元格纯文本给 Tooltip。 */
interface HastNode {
	type?: string;
	value?: string;
	children?: HastNode[];
}

function nodeText(node: HastNode | undefined): string {
	if (node?.type === "text") return node.value ?? "";
	return (node?.children ?? []).map(nodeText).join("");
}

/** 表格单元格：行间顶线 + 非首列左边线，四周交由外层卡片；长文本最多 4 行省略。
 * 通过 Markdown 的 components.td 覆盖内置渲染，内边距由 MarkdownTableCard 按变体统一给。 */
export function MarkdownTableCell({ node, children, ...props }: ComponentPropsWithoutRef<"td"> & ExtraProps) {
	const cellRef = useRef<HTMLTableCellElement>(null);
	// 是否长文本直接写到 td 的 data 属性，不走 state：流式每次追字都重渲染，React 不管理该属性不会被抹掉。
	useLayoutEffect(() => {
		const cell = cellRef.current;
		if (!cell) return;
		if (estimateTextWidth(nodeText(node)) > LONG_TEXT_THRESHOLD) cell.setAttribute("data-long-text", "");
		else cell.removeAttribute("data-long-text");
	});
	return (
		<td
			{...props}
			ref={cellRef}
			className="border-t border-l border-[var(--kit-border)] align-middle break-words first:border-l-0 first:font-medium first:whitespace-nowrap [&[data-long-text]_>_span]:min-w-[200px]"
		>
			{/* 省略类放在触发器 span 上：overflowOnly 按触发器实际溢出判定，未截断不出提示。 */}
			<Tooltip overflowOnly side="top" className="line-clamp-4" content={nodeText(node)}>
				{children}
			</Tooltip>
		</td>
	);
}
