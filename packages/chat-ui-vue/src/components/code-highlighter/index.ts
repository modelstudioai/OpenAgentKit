import type { RootContent } from "hast";
import { common, createLowlight } from "lowlight";
import { computed, defineComponent, h, ref, type VNode } from "vue";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { slotText } from "../slot-text.ts";
import codeHighlighterStrings, { type CodeHighlighterStrings } from "./strings.ts";

export { type CodeHighlighterStrings, codeHighlighterStrings };

const highlighter = createLowlight(common);
const maxHighlightLength = 50_000;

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

function renderTokens(nodes: RootContent[]): Array<VNode | string> {
	const out: Array<VNode | string> = [];
	for (const node of nodes) {
		if (node.type === "text") out.push(node.value);
		else if (node.type === "element") {
			out.push(h("span", { class: tokenClass(node.properties?.className) }, renderTokens(node.children)));
		}
	}
	return out;
}

/** 输入与语言不变时复用高亮节点，工具详情和代码块各自管理外层排版。 */
export const HighlightTokens = defineComponent({
	name: "HighlightTokens",
	props: {
		text: { type: String, required: true },
		language: { type: String, required: true },
	},
	setup(props) {
		return () => {
			const { language, text } = props;
			if (text.length > maxHighlightLength || !highlighter.registered(language)) return text;
			try {
				return renderTokens(highlighter.highlight(language, text).children);
			} catch {
				return text;
			}
		};
	},
});

/** 只渲染语法树与原文；未知语言保留为纯文本，不执行代码或插入 HTML。 */
export const CodeHighlighter = defineComponent({
	name: "CodeHighlighter",
	props: {
		lang: { type: String, default: undefined },
		header: { type: [String, Boolean], default: undefined },
		copyable: { type: Boolean, default: true },
		showLineNumbers: { type: Boolean, default: false },
		className: { type: String, default: undefined },
		strings: { type: Object as () => Partial<CodeHighlighterStrings>, default: undefined },
	},
	setup(props, { slots }) {
		const strings = computed(() => resolveStrings(codeHighlighterStrings, useKitLocale(), props.strings));
		const copyState = ref<"" | "success" | "error">("");
		const copy = async (code: string) => {
			try {
				await navigator.clipboard.writeText(code);
				copyState.value = "success";
			} catch {
				copyState.value = "error";
			}
		};

		const renderHeader = (code: string, label: string) => {
			if (props.header === false) return null;
			return h("div", { class: "flex min-h-12 items-center justify-between gap-2 py-2 pr-2 pl-5" }, [
				h("div", { class: "flex min-w-0 items-center gap-2" }, [
					h(
						"svg",
						{
							viewBox: "0 0 24 24",
							fill: "none",
							stroke: "currentColor",
							"stroke-width": "1.5",
							"stroke-linecap": "round",
							"stroke-linejoin": "round",
							"aria-hidden": "true",
							class: "size-4 shrink-0 text-[var(--kit-fg)]",
						},
						[
							h("path", { d: "M10 12.5 8 15l2 2.5" }),
							h("path", { d: "m14 12.5 2 2.5-2 2.5" }),
							h("path", { d: "M14 2v4a2 2 0 0 0 2 2h4" }),
							h("path", { d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" }),
						],
					),
					h(
						"span",
						{
							class:
								"min-w-0 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg)]",
							title: label,
						},
						label,
					),
				]),
				props.copyable
					? h(
							"button",
							{
								type: "button",
								"aria-label": strings.value.copyCode,
								class:
									"inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--kit-fg)] transition-colors hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
								onClick: () => void copy(code),
							},
							[
								h(
									"svg",
									{
										viewBox: "0 0 24 24",
										fill: "none",
										stroke: "currentColor",
										"stroke-width": "1.5",
										"stroke-linecap": "round",
										"stroke-linejoin": "round",
										"aria-hidden": "true",
										class: "size-4",
									},
									[
										h("rect", { x: "9", y: "9", width: "13", height: "13", rx: "2", ry: "2" }),
										h("path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" }),
									],
								),
							],
						)
					: null,
				h(
					"span",
					{ role: "status", class: "sr-only" },
					copyState.value === "success" ? "✓" : copyState.value === "error" ? "×" : "",
				),
			]);
		};

		const renderBody = (code: string, language: string) =>
			h(
				"pre",
				{
					role: "region",
					"aria-label": strings.value.contentAria,
					tabindex: 0,
					class: `m-0 flex overflow-x-auto rounded-none border-0 font-mono text-[length:var(--kit-text-base)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] ${
						props.header === false ? "p-3 leading-6" : "pt-3 px-5 pb-5 leading-[var(--kit-leading-caption)]"
					}`,
				},
				[
					props.showLineNumbers
						? h(
								"span",
								{
									"aria-hidden": "true",
									class: "shrink-0 select-none pr-2.5 text-right text-[var(--kit-fg-muted)]",
								},
								Array.from({ length: code.split("\n").length }, (_, index) => index + 1).join("\n"),
							)
						: null,
					h(
						"code",
						{
							"data-language": language,
							class: "block min-w-0 flex-1 whitespace-pre rounded-none border-0 bg-transparent p-0 text-inherit",
						},
						[h(HighlightTokens, { language, text: code })],
					),
				],
			);

		return () => {
			const code = slotText(slots.default?.());
			const language = props.lang?.trim().toLowerCase() || "text";
			const label = typeof props.header === "string" ? props.header : language;
			return h(
				"section",
				{
					"data-code-highlighter": "",
					"aria-label": strings.value.blockAria,
					class: `my-2 min-w-0 overflow-hidden text-[var(--kit-fg)] ${
						props.header === false
							? "rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-bg-subtle)]"
							: "rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)]"
					} ${props.className ?? ""}`,
				},
				[renderHeader(code, label), renderBody(code, language)],
			);
		};
	},
});
