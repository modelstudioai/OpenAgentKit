import { defineComponent, h, type InjectionKey, type PropType, provide, type Ref, ref } from "vue";
import { withIdentifierBreaks } from "../../kit-i18n/index.ts";

const DOT = "size-2 shrink-0 rounded-full";

function dotTone(state: "idle" | "done" | "failed"): string {
	return state === "done"
		? "bg-[var(--kit-success)]"
		: state === "failed"
			? "bg-[var(--kit-danger)]"
			: "bg-[var(--kit-border)]";
}

/** 运行指示环：仅允许动态效果时旋转。 */
export const ProcessSpinner = defineComponent({
	name: "ProcessSpinner",
	props: { className: { type: String, default: "" } },
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					fill: "none",
					"aria-hidden": "true",
					class: `motion-safe:animate-spin ${props.className}`,
				},
				[
					h("circle", { cx: "12", cy: "12", r: "9", stroke: "currentColor", "stroke-width": "3", opacity: "0.2" }),
					h("path", {
						d: "M21 12a9 9 0 0 0-9-9",
						stroke: "currentColor",
						"stroke-width": "3",
						"stroke-linecap": "round",
					}),
				],
			);
	},
});

/** 运行中文案后的动态省略号。 */
export const ProcessDots = defineComponent({
	name: "ProcessDots",
	setup() {
		return () =>
			h(
				"span",
				{ "aria-hidden": "true", class: "inline-flex tracking-[0.1em]" },
				[0, 160, 320].map((delay) =>
					h("span", { key: delay, class: "motion-safe:animate-pulse", style: { animationDelay: `${delay}ms` } }, "."),
				),
			);
	},
});

function StepMarker(state: "idle" | "running" | "done" | "failed", className = "") {
	if (state === "running")
		return h(ProcessSpinner, { className: `size-3.5 shrink-0 text-[var(--kit-accent)] ${className}` });
	if (state === "done" || state === "failed")
		return h(
			"svg",
			{
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				"stroke-width": "2.5",
				"aria-hidden": "true",
				class: `size-3.5 shrink-0 ${state === "done" ? "text-[var(--kit-success)]" : "text-[var(--kit-danger)]"} ${className}`,
			},
			[
				state === "done"
					? h("path", { "stroke-linecap": "round", "stroke-linejoin": "round", d: "m5 13 4 4L19 7" })
					: h("path", { "stroke-linecap": "round", d: "M6 6l12 12M18 6 6 18" }),
			],
		);
	return h("span", { "aria-hidden": "true", class: `${DOT} ${dotTone(state)} ${className}` });
}

export function stepChevron(className: string) {
	return h(
		"svg",
		{
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			"aria-hidden": "true",
			class: `size-4 shrink-0 text-[var(--kit-fg)] opacity-40 transition-transform duration-[var(--kit-duration-fast)] motion-reduce:transition-none ${className}`,
		},
		[h("path", { "stroke-linecap": "round", "stroke-linejoin": "round", d: "m9 6 6 6-6 6" })],
	);
}

/** 首次展开才为工具参数和结果创建高亮节点，折叠仍由原生 details 处理。 */
export const StepVisited: InjectionKey<Readonly<Ref<boolean>>> = Symbol("step-visited");

type Source = { kind: "local" | "cloud"; label: string };
function sourceTag(source?: Source) {
	return source
		? h(
				"span",
				{
					"data-tool-source": source.kind,
					class:
						"shrink-0 self-center rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] px-1.5 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] font-medium text-[var(--kit-fg-muted)] data-[tool-source=local]:bg-[var(--kit-user-bubble)] data-[tool-source=local]:text-[var(--kit-accent)]",
				},
				source.label,
			)
		: null;
}

/** 执行过程中的状态行。有详情时默认收起，无详情时只展示状态。 */
export const ProcessStep = defineComponent({
	name: "ProcessStep",
	props: {
		verb: { type: String, default: "" },
		source: { type: Object as PropType<Source>, default: undefined },
		preview: { type: String, default: undefined },
		status: { type: String, default: undefined },
		state: { type: String as PropType<"idle" | "running" | "done" | "failed">, default: "idle" },
		ariaLabel: { type: String, required: true },
		className: { type: String, default: "" },
		contentMaxHeight: { type: String, default: "max-h-80" },
	},
	setup(props, { slots }) {
		const visited = ref(false);
		provide(StepVisited, visited);
		function onToggle(event: Event) {
			if ((event.currentTarget as HTMLDetailsElement).open) visited.value = true;
		}
		return () => {
			const detail = slots.default;
			const showStatus = !detail || props.state === "running" || props.state === "failed";
			const rootClass = `min-w-0 text-[length:var(--kit-text-label)] animate-[var(--kit-animate-in)] ${props.className}`;
			// 长工具名可能换行，状态图标、状态文案与展开箭头始终以第一行的行高为准。
			const rowClass =
				"flex min-w-0 items-start gap-1.5 leading-[var(--kit-leading-label)] sm:gap-2 rounded-[var(--kit-radius-sm)] px-2 py-1.5 text-[var(--kit-fg-muted)]";
			const row = [
				h("span", { class: "grid h-[var(--kit-leading-label)] shrink-0 place-items-center" }, [
					StepMarker(props.state),
				]),
				sourceTag(props.source),
				h(
					"span",
					{
						title: props.verb,
						class:
							"min-w-0 truncate text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg)] [overflow-wrap:anywhere] group-open/step:whitespace-normal group-open/step:text-pretty",
					},
					withIdentifierBreaks(props.verb),
				),
				props.preview
					? h(
							"span",
							{ title: props.preview, class: "min-w-0 flex-1 truncate text-[var(--kit-fg-muted)]" },
							props.preview,
						)
					: null,
				showStatus && props.status
					? h(
							"span",
							{
								class: `ml-auto inline-flex shrink-0 items-center gap-1 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-label)] ${props.state === "failed" ? "text-[var(--kit-danger)]" : ""}`,
							},
							[props.status, props.state === "running" ? h(ProcessDots) : null],
						)
					: null,
			];
			if (!detail) return h("div", { class: `${rootClass} ${rowClass}` }, row);
			return h("details", { "aria-label": props.ariaLabel, class: `kit-collapse group/step ${rootClass}`, onToggle }, [
				h(
					"summary",
					{
						class: `${rowClass} cursor-pointer list-none transition-colors select-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden`,
					},
					[
						...row,
						h("span", { class: "ml-auto grid h-[var(--kit-leading-label)] shrink-0 place-items-center" }, [
							stepChevron("group-open/step:rotate-90"),
						]),
					],
				),
				h(
					"div",
					{
						class: `group-open/step:animate-[var(--kit-animate-expand)] my-1 ${props.contentMaxHeight} min-w-0 overflow-y-auto [scrollbar-width:thin]`,
					},
					detail(),
				),
			]);
		};
	},
});

/** 参数与结果各自成块，语言标识与标题同行。 */
export const ProcessValue = defineComponent({
	name: "ProcessValue",
	props: {
		label: { type: String, required: true },
		lang: { type: String, default: undefined },
	},
	setup(props, { slots }) {
		return () =>
			h("section", { class: "min-w-0 rounded-[var(--kit-radius-panel)] bg-[var(--kit-bg-subtle)] px-3 py-2.5" }, [
				h(
					"div",
					{
						class:
							"mb-1.5 flex items-center justify-between gap-2 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]",
					},
					[
						h("span", { class: "font-medium" }, props.label),
						props.lang ? h("span", { class: "font-mono uppercase" }, props.lang) : null,
					],
				),
				slots.default?.(),
			]);
	},
});

export const ProcessValueCode = defineComponent({
	name: "ProcessValueCode",
	props: { text: { type: String, required: true } },
	setup(props) {
		return () =>
			h(
				"pre",
				{
					class:
						"font-mono text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg)] [overflow-wrap:anywhere] whitespace-pre-wrap",
				},
				props.text,
			);
	},
});
