import { defineComponent, h, type PropType } from "vue";
import { ChevronRightIcon, CircleCheckFilledIcon, InfoIcon, XIcon } from "../../icons/index.ts";
import { resolveStrings, useKitLocale } from "../../kit-i18n/index.ts";
import { Markdown } from "../../markdown/index.ts";
import { ProcessDots, ProcessSpinner } from "../step/index.ts";
import reasoningBlockStrings, { type ReasoningBlockStrings } from "./strings.ts";

export { type ReasoningBlockStrings, reasoningBlockStrings };

type ReasoningStatus = "streaming" | "done" | "failed" | "interrupted";

function marker(status?: ReasoningStatus) {
	if (status === "streaming") return h(ProcessSpinner, { className: "size-5 text-[var(--kit-thinking)]" });
	if (status === "failed") return h(XIcon, { size: 20, class: "shrink-0 text-[var(--kit-danger)]" });
	if (status === "interrupted") return h(InfoIcon, { size: 16, class: "shrink-0 text-[var(--kit-fg-muted)]" });
	return h(CircleCheckFilledIcon, { size: 16, class: "shrink-0 text-[var(--kit-fg)]" });
}

// 复用 Markdown 解析与安全过滤，仅在思考卡内压紧段落和标题。第二个 H2 起按小节分隔。
const THINKING =
	"flex flex-col text-[length:var(--kit-text-label)]! leading-[var(--kit-leading-caption)]! text-[var(--kit-fg-muted)] " +
	"[&_:is(p,h1,h2,h3,h4,h5,h6)]:m-0 [&_:is(p,h1,h2,h3,h4,h5,h6)]:py-0.5 [&_:is(p,h1,h2,h3,h4,h5,h6)]:[font:inherit] " +
	"[&_:is(ol,ul,li,blockquote)]:my-0 [&_li]:pl-0 [&>hr]:my-2 " +
	"[&>h2:not(:first-of-type)]:mt-2 [&>h2:not(:first-of-type)]:border-t [&>h2:not(:first-of-type)]:border-[var(--kit-border)] [&>h2:not(:first-of-type)]:pt-2.5";

export const ReasoningBlock = defineComponent({
	name: "ReasoningBlock",
	props: {
		text: { type: String, required: true },
		status: { type: String as PropType<ReasoningStatus>, default: undefined },
		className: { type: String, default: "" },
		contentMaxHeight: { type: String, default: "max-h-80" },
		strings: { type: Object as () => Partial<ReasoningBlockStrings>, default: undefined },
	},
	setup(props) {
		return () => {
			const strings = resolveStrings(reasoningBlockStrings, useKitLocale(), props.strings);
			const streaming = props.status === "streaming";
			const label =
				props.status === "failed"
					? strings.failed
					: props.status === "interrupted"
						? strings.interrupted
						: strings.label;
			return h(
				"details",
				{
					// 保持同一展开条件时交给原生 details 维护手动开合，增量正文不会重新展开。
					open: streaming || Boolean(props.text),
					"aria-label": strings.aria,
					class: `kit-collapse group/reasoning min-w-0 overflow-hidden rounded-[var(--kit-radius-panel)] bg-[var(--kit-thinking-bg)] text-[length:var(--kit-text-base)] animate-[var(--kit-animate-in)] ${props.className}`,
				},
				[
					h(
						"summary",
						{
							class:
								"flex min-w-0 cursor-pointer list-none items-center justify-between gap-2 px-2 py-1 select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden",
						},
						[
							h("span", { class: "inline-flex min-h-8 min-w-0 items-center" }, [
								h("span", { class: "flex size-6 shrink-0 items-center justify-center" }, [marker(props.status)]),
								h(
									"span",
									{
										class:
											"ml-1 min-w-0 leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]",
									},
									[label, streaming ? h(ProcessDots) : null],
								),
							]),
							h(
								"span",
								{
									class:
										"flex size-6 shrink-0 items-center justify-center rounded-full text-[var(--kit-fg-muted)] transition-colors hover:bg-[var(--kit-bg-subtle)]",
								},
								[
									h(ChevronRightIcon, {
										size: 16,
										class:
											"shrink-0 text-[var(--kit-fg)] transition-transform duration-[var(--kit-duration-fast)] group-open/reasoning:rotate-90 motion-reduce:transition-none",
									}),
								],
							),
						],
					),
					h(
						"div",
						{
							class: `min-w-0 overflow-y-auto px-3 pb-3 [scrollbar-width:thin] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--kit-scrollbar-thumb)] ${props.contentMaxHeight}`,
						},
						[h(Markdown, { class: THINKING }, () => props.text)],
					),
				],
			);
		};
	},
});
