import { defineComponent, h, type PropType } from "vue";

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

/** 执行过程中的状态行。有详情时默认收起，无详情时只展示状态。 */
export const ProcessStep = defineComponent({
	name: "ProcessStep",
	props: {
		verb: { type: String, default: "" },
		preview: { type: String, default: undefined },
		status: { type: String, default: undefined },
		state: { type: String as PropType<"idle" | "running" | "done" | "failed">, default: "idle" },
		ariaLabel: { type: String, required: true },
		className: { type: String, default: "" },
		contentMaxHeight: { type: String, default: "max-h-80" },
	},
	setup(props, { slots }) {
		return () => {
			const detail = slots.default;
			const showStatus = !detail || props.state === "running" || props.state === "failed";
			const rootClass = `min-w-0 text-[length:var(--kit-text-label)] animate-[var(--kit-animate-in)] ${props.className}`;
			const rowClass =
				"flex min-w-0 items-center gap-2 rounded-[var(--kit-radius-sm)] px-2 py-1.5 text-[var(--kit-fg-muted)]";
			const row = [
				StepMarker(props.state),
				h(
					"span",
					{
						class:
							"min-w-0 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg)] [overflow-wrap:anywhere]",
					},
					props.verb,
				),
				props.preview
					? h("span", { class: "flex min-w-0 flex-1 items-baseline text-[var(--kit-fg-muted)]" }, [
							h("span", { class: "min-w-0 flex-1 truncate" }, props.preview),
						])
					: null,
				showStatus && props.status
					? h(
							"span",
							{
								class: `ml-auto inline-flex shrink-0 items-center gap-1 text-[length:var(--kit-text-caption)] ${props.state === "failed" ? "text-[var(--kit-danger)]" : ""}`,
							},
							[props.status, props.state === "running" ? h(ProcessDots) : null],
						)
					: null,
			];
			if (!detail) return h("div", { class: `${rootClass} ${rowClass}` }, row);
			return h("details", { "aria-label": props.ariaLabel, class: `kit-collapse group/step ${rootClass}` }, [
				h(
					"summary",
					{
						class: `${rowClass} cursor-pointer list-none transition-colors select-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] [&::-webkit-details-marker]:hidden`,
					},
					[
						...row,
						h(
							"svg",
							{
								viewBox: "0 0 24 24",
								fill: "none",
								stroke: "currentColor",
								"stroke-width": "1.5",
								"aria-hidden": "true",
								class: "size-4 shrink-0 transition-transform group-open/step:rotate-90",
							},
							[h("path", { "stroke-linecap": "round", "stroke-linejoin": "round", d: "m9 6 6 6-6 6" })],
						),
					],
				),
				// 缩进 30px = 头部 8（px-2）+ 14（状态图标）+ 8（gap），展开正文与工具名文本左对齐。
				h(
					"div",
					{
						class: `group-open/step:animate-[var(--kit-animate-expand)] mt-2 mb-3 ${props.contentMaxHeight} min-w-0 overflow-y-auto pr-2 ml-[30px]`,
					},
					detail(),
				),
			]);
		};
	},
});

/** 值展示的 tint 块：标签与可选语言行进块内顶部（设计稿 312:14842 行距 16px），内容按 13/20 弱化排版；语义由调用方决定。 */
export const ProcessValue = defineComponent({
	name: "ProcessValue",
	props: {
		label: { type: String, required: true },
		lang: { type: String, default: undefined },
	},
	setup(props, { slots }) {
		return () =>
			h("section", { class: "min-w-0 rounded-[var(--kit-radius-panel)] bg-[var(--kit-bg-subtle)] px-5 pt-2 pb-4" }, [
				h(
					"p",
					{
						class:
							"mb-4 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]",
					},
					props.label,
				),
				props.lang
					? h(
							"p",
							{
								class:
									"mb-4 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] font-medium text-[var(--kit-fg-muted)]",
							},
							props.lang,
						)
					: null,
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
						"font-mono text-[length:var(--kit-text-label)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)] [overflow-wrap:anywhere] whitespace-pre-wrap",
				},
				props.text,
			);
	},
});
