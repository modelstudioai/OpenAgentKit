import {
	MCP_INPUT_PREFIX,
	mcpInputMarkerRanges,
	SKILL_INPUT_PREFIX,
	type SkillInputMarker,
	skillInputMarkerRanges,
	skillInputTokens,
} from "@openagentkit/sdk/protocol";
import {
	computed,
	defineComponent,
	h,
	type InjectionKey,
	inject,
	nextTick,
	onMounted,
	onScopeDispose,
	type PropType,
	provide,
	reactive,
	ref,
	type VNode,
	watch,
} from "vue";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import senderStrings, { type SenderStrings } from "./strings.ts";

export { type SenderStrings, senderStrings };

export type SenderSubmitType = "enter" | "shiftEnter" | false;

/** 结构化占位片段：字符串为普通文本，`{ tag }` 渲染成描边小芯片（设计稿 68-21663 的 /、@ 提示）。 */
export type SenderPlaceholderSegment = string | { tag: string };
export type SenderSemantic = "root" | "prefix" | "input" | "suffix" | "footer";

export interface SenderSkill {
	name: string;
	description?: string;
}

/** MCP 服务条目：与 SenderSkill 同形。`@name ` 标记投影成 chip，发送后保留在正文里表达意图（ADR-0016）。 */
export interface SenderMcpServer {
	name: string;
	description?: string;
}

export interface SenderSelection {
	start: number;
	end: number;
}

export interface BackspaceReplacement {
	value: string;
	caret: number;
}

interface SenderState {
	variant: "default" | "workspace";
	value: string;
	disabled: boolean;
	loading: boolean;
	submitDisabled: boolean;
	clear: () => void;
	cancel: () => void;
	strings: SenderStrings;
}

const SenderKey: InjectionKey<SenderState> = Symbol("kit-sender");

function cx(...names: Array<string | false | undefined>): string {
	return names.filter(Boolean).join(" ");
}

const ACTION =
	"inline-flex shrink-0 items-center justify-center text-[length:var(--kit-text-base)] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";

const SenderActionIcon = defineComponent({
	name: "SenderActionIcon",
	props: { action: { type: String as () => "send" | "stop", required: true } },
	setup(props) {
		const state = inject(SenderKey)!;
		return () =>
			h("span", { class: "inline-flex items-center gap-1" }, [
				h("span", { class: "sr-only" }, props.action === "send" ? state.strings.send : state.strings.stop),
				h(
					"svg",
					{
						"aria-hidden": "true",
						viewBox: "0 0 24 24",
						class: "size-5",
						fill: "none",
						stroke: "currentColor",
						"stroke-width": "2",
					},
					[
						props.action === "send"
							? h("path", { "stroke-linecap": "round", "stroke-linejoin": "round", d: "M12 19V5m-6 6 6-6 6 6" })
							: h("rect", { x: "6", y: "6", width: "12", height: "12", rx: "2", fill: "currentColor", stroke: "none" }),
					],
				),
			]);
	},
});

export const SendButton = defineComponent({
	name: "SendButton",
	setup(_props, { slots }) {
		const state = inject(SenderKey)!;
		return () =>
			h(
				"button",
				{
					type: "submit",
					disabled: state.disabled || state.loading || state.submitDisabled || !state.value.trim(),
					class: cx(
						ACTION,
						"bg-[var(--kit-accent)] font-semibold text-[var(--kit-accent-fg)] enabled:hover:opacity-80",
						state.variant === "workspace"
							? "h-10 min-w-10 rounded-full px-2.5"
							: "rounded-[var(--kit-radius-sm)] px-4 py-2",
					),
				},
				slots.default?.() ??
					(state.variant === "workspace" ? [h(SenderActionIcon, { action: "send" })] : [state.strings.send]),
			);
	},
});

export const LoadingButton = defineComponent({
	name: "LoadingButton",
	setup(_props, { slots }) {
		const state = inject(SenderKey)!;
		return () =>
			h(
				"button",
				{
					type: "button",
					onClick: state.cancel,
					class: cx(
						ACTION,
						state.variant === "workspace"
							? "h-10 min-w-10 rounded-full bg-[var(--kit-accent)] px-2.5 text-[var(--kit-accent-fg)] hover:opacity-80"
							: "rounded-[var(--kit-radius-sm)] bg-[var(--kit-danger)] px-4 py-2 font-semibold text-[var(--kit-danger-fg)]",
					),
				},
				slots.default?.() ??
					(state.variant === "workspace" ? [h(SenderActionIcon, { action: "stop" })] : [state.strings.stop]),
			);
	},
});

export const ClearButton = defineComponent({
	name: "ClearButton",
	setup(_props, { slots }) {
		const state = inject(SenderKey)!;
		return () =>
			h(
				"button",
				{
					type: "button",
					onClick: state.clear,
					disabled: state.disabled || !state.value,
					class: cx(
						ACTION,
						"rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] px-4 py-2 text-[var(--kit-fg-muted)]",
					),
				},
				slots.default?.() ?? [state.strings.clear],
			);
	},
});

const COMPONENTS = { SendButton, LoadingButton, ClearButton };
const EMPTY_NAMES: string[] = [];

const CHIP_CLASS =
	"inline-flex select-none items-center gap-1 rounded-[var(--kit-radius-chip)] bg-[var(--kit-skill-chip-bg)] px-2 py-0.5 align-baseline text-[length:var(--kit-text-label)] font-medium text-[var(--kit-skill-chip-fg)]";
const SVG_NS = "http://www.w3.org/2000/svg";
const GLYPH_PATHS: Record<ChipKind, string[]> = {
	// 立方体（与添加菜单/候选弹层的技能 icon 同形）、扳手（MCP icon 同形）；24 viewBox、1.5 描边、currentColor。
	skill: [
		"M16.5 9.4 7.55 4.24M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96 12 12.01l8.73-5.05M12 22.08V12",
	],
	mcp: [
		"M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
	],
};

type ChipKind = "skill" | "mcp";

interface ProjectedMarker {
	kind: ChipKind;
	name: string;
	start: number;
	end: number;
}

/** 合并技能与 MCP 两种输入标记，按位置排序；chip 投影与原子删除共用。 */
function projectedMarkers(
	value: string,
	skillNames: readonly string[],
	mcpNames: readonly string[],
): ProjectedMarker[] {
	return [
		...skillInputMarkerRanges(value, skillNames).map((marker): ProjectedMarker => ({ ...marker, kind: "skill" })),
		...mcpInputMarkerRanges(value, mcpNames).map((marker): ProjectedMarker => ({ ...marker, kind: "mcp" })),
	].sort((a, b) => a.start - b.start);
}

function chipInfo(node: Node): { kind: ChipKind; name: string } | null {
	if (node.nodeType !== Node.ELEMENT_NODE) return null;
	const el = node as HTMLElement;
	if (el.dataset.skill !== undefined) return { kind: "skill", name: el.dataset.skill };
	if (el.dataset.mcp !== undefined) return { kind: "mcp", name: el.dataset.mcp };
	return null;
}

function chipPrefix(kind: ChipKind): string {
	return kind === "skill" ? SKILL_INPUT_PREFIX : MCP_INPUT_PREFIX;
}

/** 技能图标：立方体（与添加菜单/候选弹层的技能 icon 同形，24 viewBox、1.5 描边、currentColor）。 */
export const SkillGlyph = defineComponent({
	name: "SkillGlyph",
	props: { className: { type: String, default: undefined } },
	setup(props) {
		return () =>
			h(
				"svg",
				{
					"aria-hidden": "true",
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					"stroke-width": "1.5",
					class: props.className,
				},
				GLYPH_PATHS.skill.map((d) => h("path", { "stroke-linecap": "round", "stroke-linejoin": "round", d })),
			);
	},
});

/** MCP 图标：扳手（与添加菜单/候选弹层的 MCP icon 同形，24 viewBox、1.5 描边、currentColor）。 */
export const McpGlyph = defineComponent({
	name: "McpGlyph",
	props: { className: { type: String, default: undefined } },
	setup(props) {
		return () =>
			h(
				"svg",
				{
					"aria-hidden": "true",
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					"stroke-width": "1.5",
					class: props.className,
				},
				GLYPH_PATHS.mcp.map((d) => h("path", { "stroke-linecap": "round", "stroke-linejoin": "round", d })),
			);
	},
});

/** chip 节点：contenteditable=false 的原子内联块（图标 + 名称），与消息气泡 chip 同款视觉。
 *  dataset 按记号种别记名（skill / mcp），序列化时还原对应前缀的标记文本。 */
function makeChipNode(name: string, kind: ChipKind): HTMLElement {
	const chip = document.createElement("span");
	if (kind === "skill") chip.dataset.skill = name;
	else chip.dataset.mcp = name;
	chip.contentEditable = "false";
	chip.className = CHIP_CLASS;
	const glyph = document.createElementNS(SVG_NS, "svg");
	glyph.setAttribute("aria-hidden", "true");
	glyph.setAttribute("viewBox", "0 0 24 24");
	glyph.setAttribute("fill", "none");
	glyph.setAttribute("stroke", "currentColor");
	glyph.setAttribute("stroke-width", "1.5");
	glyph.setAttribute("class", "size-3.5 shrink-0");
	for (const d of GLYPH_PATHS[kind]) {
		const path = document.createElementNS(SVG_NS, "path");
		path.setAttribute("stroke-linecap", "round");
		path.setAttribute("stroke-linejoin", "round");
		path.setAttribute("d", d);
		glyph.append(path);
	}
	const label = document.createElement("span");
	label.textContent = name;
	chip.append(glyph, label);
	return chip;
}

/** 流内节点在 value 文本里的长度：chip 序列化为 `/name ` 或 `@name `（标记本体），文本按长度，其余 0。 */
function nodeTextLength(node: Node): number {
	const chip = chipInfo(node);
	if (chip) return chipPrefix(chip.kind).length + chip.name.length + 1;
	return node.nodeType === Node.TEXT_NODE ? (node.textContent?.length ?? 0) : 0;
}

function forEachFlow(root: HTMLElement, visit: (node: Node) => boolean | undefined): void {
	const walk = (node: Node): boolean => {
		for (const child of Array.from(node.childNodes)) {
			if (chipInfo(child) || child.nodeType === Node.TEXT_NODE || child.nodeName === "BR") {
				if (visit(child) === true) return true;
			} else if (child.nodeType === Node.ELEMENT_NODE && walk(child)) {
				return true;
			}
		}
		return false;
	};
	walk(root);
}

/** 浏览器原生换行会生成 div/p 行块（Enter 与 Playwright fill 均如此），按行拼接。 */
function isBlockElement(node: Node): node is HTMLElement {
	return node.nodeType === Node.ELEMENT_NODE && /^(DIV|P)$/.test((node as HTMLElement).tagName);
}

function inlineText(node: Node): string {
	const chip = chipInfo(node);
	if (chip) return `${chipPrefix(chip.kind)}${chip.name} `;
	if (node.nodeName === "BR") return "\n";
	if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
	let out = "";
	for (const child of Array.from(node.childNodes)) out += inlineText(child);
	return out;
}

function blockLines(parent: Node): string[] {
	const lines: string[] = [];
	let current = "";
	let hasInline = false;
	const flush = () => {
		if (!hasInline) return;
		lines.push(current);
		current = "";
		hasInline = false;
	};
	for (const child of Array.from(parent.childNodes)) {
		if (isBlockElement(child)) {
			flush();
			// 空行由浏览器渲染成只含一个 br 的行块；它是一个空行而不是额外换行。
			if (child.childNodes.length === 1 && child.firstChild?.nodeName === "BR") lines.push("");
			else lines.push(...blockLines(child));
			continue;
		}
		current += inlineText(child);
		hasInline = true;
	}
	flush();
	return lines;
}

/** 编辑区 DOM → 草稿文本：chip 还原为 `/name ` 标记，br 与行块还原为换行。 */
export function serializeEditable(root: HTMLElement): string {
	const out = blockLines(root).join("\n");
	return /^\n*$/.test(out) ? "" : out;
}

/** 草稿文本 → 编辑区 DOM：已知技能与 MCP 标记渲染成 chip 节点，其余为文本节点。 */
export function renderValueInto(
	root: HTMLElement,
	value: string,
	skillNames: readonly string[],
	mcpNames: readonly string[],
): void {
	root.textContent = "";
	let cursor = 0;
	for (const marker of projectedMarkers(value, skillNames, mcpNames)) {
		if (marker.start > cursor) root.append(document.createTextNode(value.slice(cursor, marker.start)));
		root.append(makeChipNode(marker.name, marker.kind));
		cursor = marker.end + (value[marker.end] === " " ? 1 : 0);
	}
	if (cursor < value.length) root.append(document.createTextNode(value.slice(cursor)));
}

function textOffsetAt(root: HTMLElement, container: Node, offsetInContainer: number): number {
	let total = 0;
	let found: number | null = null;
	forEachFlow(root, (node) => {
		if (node === container) {
			found = total + offsetInContainer;
			return true;
		}
		total += nodeTextLength(node);
		return false;
	});
	if (found !== null) return found;
	if (container === root) {
		let index = 0;
		let acc = 0;
		let boundary: number | null = null;
		forEachFlow(root, (node) => {
			if (index >= offsetInContainer) {
				boundary = acc;
				return true;
			}
			acc += nodeTextLength(node);
			index++;
			return false;
		});
		return boundary ?? acc;
	}
	return total;
}

/** 当前选区在 value 文本中的 [start, end]（未聚焦时 0,0）。 */
export function selectionOffsets(root: HTMLElement): { start: number; end: number } {
	const selection = window.getSelection();
	if (!selection || selection.rangeCount === 0) return { start: 0, end: 0 };
	const range = selection.getRangeAt(0);
	if (!root.contains(range.startContainer)) return { start: 0, end: 0 };
	const start = textOffsetAt(root, range.startContainer, range.startOffset);
	const end = textOffsetAt(root, range.endContainer, range.endOffset);
	return { start: Math.min(start, end), end: Math.max(start, end) };
}

function setCaretAtTextOffset(root: HTMLElement, offset: number): void {
	const selection = window.getSelection();
	if (!selection) return;
	const active = document.activeElement;
	if (active !== root && !(active && root.contains(active))) return;
	const range = document.createRange();
	let total = 0;
	let done = false;
	forEachFlow(root, (node) => {
		const len = nodeTextLength(node);
		if (node.nodeType === Node.TEXT_NODE && total + len >= offset) {
			range.setStart(node, offset - total);
			done = true;
			return true;
		}
		if (chipInfo(node) && total === offset) {
			range.setStart(node, 0);
			done = true;
			return true;
		}
		total += len;
		return false;
	});
	if (!done) range.setStart(root, root.childNodes.length);
	range.collapse(true);
	selection.removeAllRanges();
	selection.addRange(range);
}

/** 技能标记整体删除（ADR-0016）。 */
export function atomicBackspace(
	value: string,
	selectionStart: number,
	selectionEnd: number,
	markers: readonly SkillInputMarker[],
): BackspaceReplacement | null {
	const start = Math.min(selectionStart, selectionEnd);
	const end = Math.max(selectionStart, selectionEnd);
	for (const marker of markers) {
		const wholeEnd = marker.end + (value[marker.end] === " " ? 1 : 0);
		const intersectsSelection = start !== end && start < wholeEnd && end > marker.start;
		const caretInside = start === end && start > marker.start && start <= marker.end;
		if (caretInside || intersectsSelection)
			return { value: value.slice(0, marker.start) + value.slice(wholeEnd), caret: marker.start };
	}
	return null;
}

function submitKeyDown(event: KeyboardEvent, submitType: SenderSubmitType): boolean {
	if (event.key !== "Enter" || submitType === false) return false;
	const shouldSubmit = submitType === "enter" ? !event.shiftKey : event.shiftKey;
	event.preventDefault();
	if (!shouldSubmit) document.execCommand("insertLineBreak");
	return shouldSubmit;
}

function canSubmit(state: {
	disabled: boolean;
	readOnly: boolean;
	loading: boolean;
	submitDisabled: boolean;
	value: string;
}): boolean {
	return !state.disabled && !state.readOnly && !state.loading && !state.submitDisabled && state.value.trim().length > 0;
}

function rowRange(autoSize: boolean | { minRows?: number; maxRows?: number } | undefined): [number, number] {
	if (autoSize === false) return [1, 1];
	if (autoSize === true || autoSize === undefined) return [1, 6];
	return [autoSize.minRows ?? 1, autoSize.maxRows ?? 6];
}

/** 输入框：contenteditable 是编辑态源，value 是其序列化投影（与 React 版一致）。 */
export const Sender = defineComponent({
	name: "Sender",
	props: {
		variant: { type: String as () => "default" | "workspace", default: "default" },
		value: { type: String, default: undefined },
		defaultValue: { type: String, default: "" },
		loading: { type: Boolean, default: false },
		/** 流光边框（履带式彩环）：描边环与光晕几何见 theme.css 的 .kit-sender-glow 族。默认开启，业务可传 false 关闭。 */
		glow: { type: Boolean, default: true },
		submitDisabled: { type: Boolean, default: false },
		disabled: { type: Boolean, default: false },
		readOnly: { type: Boolean, default: false },
		/** 占位文案：字符串走编辑区 ::before；数组渲染「文本 + tag 芯片」overlay，仅空草稿显示。
		 *  缺省按 submitType 取 strings 内置文案。 */
		placeholder: { type: [String, Array] as PropType<string | SenderPlaceholderSegment[]>, default: undefined },
		skills: { type: Array as () => SenderSkill[], default: undefined },
		mcpServers: { type: Array as () => SenderMcpServer[], default: undefined },
		submitType: { type: [String, Boolean] as PropType<SenderSubmitType>, default: "enter" },
		autoSize: {
			type: [Boolean, Object] as PropType<boolean | { minRows?: number; maxRows?: number }>,
			default: true,
		},
		inputProps: { type: Object as () => Record<string, unknown>, default: undefined },
		className: { type: String, default: undefined },
		classNames: { type: Object as () => Partial<Record<SenderSemantic, string>>, default: () => ({}) },
		suffix: { type: Boolean, default: true },
		strings: { type: Object as () => Partial<SenderStrings>, default: undefined },
		onKeyDown: { type: Function as PropType<(event: KeyboardEvent) => void>, default: undefined },
	},
	emits: ["update:value", "change", "submit", "cancel", "selection-change", "paste-file"],
	setup(props, { slots, emit, expose }) {
		const strings = computed(() => resolveStrings(senderStrings, useKitLocale(), props.strings));
		const innerValue = ref(props.defaultValue);
		const currentValue = computed(() => props.value ?? innerValue.value);
		const rootRef = ref<HTMLFormElement | null>(null);
		const inputRef = ref<HTMLDivElement | null>(null);
		const pendingCaret = ref<number | null>(null);
		// 流光边框（履带式彩环）：loop = 2×实测宽度写入 --kit-glow-loop（镜像闭环接缝对齐），
		// 几何/色表冻结在 theme.css 的 .kit-sender-glow 族；关闭/卸载时清掉内联变量。
		let glowObserver: ResizeObserver | null = null;
		const stopGlowObserver = () => {
			glowObserver?.disconnect();
			glowObserver = null;
			rootRef.value?.style.removeProperty("--kit-glow-loop");
		};
		const startGlowObserver = () => {
			stopGlowObserver();
			if (!props.glow) return;
			const root = rootRef.value;
			if (!root) return;
			const sync = () => root.style.setProperty("--kit-glow-loop", `${root.offsetWidth * 2}px`);
			sync();
			glowObserver = new ResizeObserver(sync);
			glowObserver.observe(root);
		};
		onMounted(startGlowObserver);
		watch(
			() => props.glow,
			() => startGlowObserver(),
		);
		onScopeDispose(stopGlowObserver);
		const skillNames = computed(() => props.skills?.map((skill) => skill.name) ?? EMPTY_NAMES);
		const mcpNames = computed(() => props.mcpServers?.map((server) => server.name) ?? EMPTY_NAMES);
		const editable = computed(() => !props.disabled && !props.readOnly);
		const placeholder = computed(
			() =>
				props.placeholder ??
				(props.submitType === "enter"
					? strings.value.placeholderEnter
					: props.submitType === "shiftEnter"
						? strings.value.placeholderShiftEnter
						: strings.value.placeholderPlain),
		);
		/** data-placeholder 只接受字符串：数组形态不设置（::before 缺 attr 不渲染），占位交给 overlay。 */
		const placeholderText = computed(() => (typeof placeholder.value === "string" ? placeholder.value : undefined));

		const update = (next: string) => {
			if (props.value === undefined) innerValue.value = next;
			emit("update:value", next);
			emit("change", next);
		};
		const emitSelection = (caret: number) => emit("selection-change", { start: caret, end: caret });
		const commit = (next: string, caret: number | null = null) => {
			pendingCaret.value = caret;
			update(next);
		};

		const syncDom = () => {
			const element = inputRef.value;
			if (!element) return;
			const stale =
				serializeEditable(element) !== currentValue.value || (currentValue.value === "" && element.firstChild !== null);
			if (!stale) {
				pendingCaret.value = null;
				return;
			}
			renderValueInto(element, currentValue.value, skillNames.value, mcpNames.value);
			const caret = pendingCaret.value ?? (currentValue.value === "" ? 0 : null);
			pendingCaret.value = null;
			if (caret !== null) {
				setCaretAtTextOffset(element, caret);
				emitSelection(caret);
			}
		};
		onMounted(syncDom);
		watch([currentValue, skillNames, mcpNames], syncDom, { flush: "post" });

		const submit = () => {
			if (!canSubmit({ ...props, value: currentValue.value })) return;
			const skills = skillInputTokens(currentValue.value, skillNames.value);
			emit("submit", currentValue.value, skills.length ? skills : undefined);
		};
		const reportSelection = () => {
			if (inputRef.value) emit("selection-change", selectionOffsets(inputRef.value));
		};

		const handleAtomicBackspace = (event: KeyboardEvent): boolean => {
			if (event.key !== "Backspace" || !editable.value) return false;
			const element = inputRef.value;
			if (!element) return false;
			const { start, end } = selectionOffsets(element);
			const atomic = atomicBackspace(
				currentValue.value,
				start,
				end,
				projectedMarkers(currentValue.value, skillNames.value, mcpNames.value),
			);
			if (!atomic) return false;
			event.preventDefault();
			commit(atomic.value, atomic.caret);
			return true;
		};

		const handleKeyDown = (event: KeyboardEvent) => {
			// 输入法合成中的回车用于确认候选词；Safari 合成结束后会补发 keyCode 229。
			if (event.isComposing || event.keyCode === 229) return;
			// 候选层（Suggestion）确认选择时会 preventDefault；同一次 Enter 不能再提交。
			props.onKeyDown?.(event);
			if (event.defaultPrevented) return;
			if (handleAtomicBackspace(event)) return;
			if (submitKeyDown(event, props.submitType)) submit();
		};

		const handleInput = () => {
			const element = inputRef.value;
			if (!element) return;
			update(serializeEditable(element));
			reportSelection();
		};

		const handlePaste = (event: ClipboardEvent) => {
			if (!editable.value) return;
			const files = Array.from(event.clipboardData?.files ?? []);
			if (files.length > 0) {
				event.preventDefault();
				emit("paste-file", files);
				return;
			}
			const text = event.clipboardData?.getData("text/plain");
			if (text) {
				event.preventDefault();
				document.execCommand("insertText", false, text);
			}
		};

		const insert = (text: string) => {
			const element = inputRef.value;
			if (!element) return update(currentValue.value + text);
			const { start, end } = selectionOffsets(element);
			update(currentValue.value.slice(0, start) + text + currentValue.value.slice(end));
		};
		const replaceRange = (start: number, end: number, text: string) => {
			commit(currentValue.value.slice(0, start) + text + currentValue.value.slice(end), start + text.length);
		};

		expose({
			get nativeElement() {
				return rootRef.value;
			},
			get inputElement() {
				return inputRef.value;
			},
			focus: () => inputRef.value?.focus(),
			blur: () => inputRef.value?.blur(),
			clear: () => update(""),
			insert,
			replaceRange,
		});

		const state: SenderState = reactive({
			get variant() {
				return props.variant;
			},
			get value() {
				return currentValue.value;
			},
			get disabled() {
				return !editable.value;
			},
			get loading() {
				return props.loading;
			},
			get submitDisabled() {
				return props.submitDisabled;
			},
			clear: () => update(""),
			cancel: () => emit("cancel"),
			get strings() {
				return strings.value;
			},
		});
		provide(SenderKey, state);

		let rowObserver: ResizeObserver | null = null;
		watch(
			() => [props.autoSize, inputRef.value] as const,
			async () => {
				rowObserver?.disconnect();
				rowObserver = null;
				const element = inputRef.value;
				if (!element) return;
				await nextTick();
				const [minRows, maxRows] = rowRange(props.autoSize);
				const resize = () => {
					if (element.clientWidth === 0) return;
					const style = getComputedStyle(element);
					const line = Number.parseFloat(style.lineHeight);
					if (!Number.isFinite(line) || line <= 0) return;
					const pad = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
					element.style.minHeight = `${minRows * line + pad}px`;
					element.style.maxHeight = Number.isFinite(maxRows) ? `${maxRows * line + pad}px` : "";
				};
				resize();
				if (typeof ResizeObserver === "undefined") return;
				rowObserver = new ResizeObserver(resize);
				rowObserver.observe(element);
			},
			{ immediate: true },
		);
		onScopeDispose(() => rowObserver?.disconnect());

		const renderInput = () =>
			h("div", {
				ref: inputRef,
				contenteditable: editable.value ? "true" : "false",
				role: "textbox",
				"aria-multiline": "true",
				"aria-label": strings.value.inputLabel,
				"aria-disabled": editable.value ? undefined : "true",
				"data-placeholder": placeholderText.value,
				"data-empty": currentValue.value ? undefined : "true",
				spellcheck: false,
				...props.inputProps,
				onInput: handleInput,
				onKeydown: handleKeyDown,
				onKeyup: reportSelection,
				onSelect: reportSelection,
				onMouseup: reportSelection,
				onFocus: reportSelection,
				onPaste: handlePaste,
				class: cx(
					"w-full overflow-y-auto whitespace-pre-wrap break-words p-2 text-[length:var(--kit-text-heading)] leading-[var(--kit-leading-body)] text-[var(--kit-fg)] caret-[var(--kit-fg)] outline-none disabled:cursor-not-allowed md:text-[length:var(--kit-text-body)]",
					// 占位单行：::before 内联且继承编辑器的 pre-wrap，窄宽度（缩放态胶囊）会折成两行；块级 + nowrap + 裁切隐藏超宽部分。
					"data-[empty=true]:before:block data-[empty=true]:before:overflow-hidden data-[empty=true]:before:whitespace-nowrap data-[empty=true]:before:pointer-events-none data-[empty=true]:before:content-[attr(data-placeholder)] data-[empty=true]:before:text-[var(--kit-fg-tertiary)]",
					props.classNames.input,
				),
			});

		/** 结构化占位（设计稿 68-21663）：数组形态不设 data-placeholder（::before 不渲染），
		 *  由 overlay 渲染「文本 + tag 芯片」；与编辑区同字体基线，单行裁切。 */
		const renderPlaceholderOverlay = () =>
			Array.isArray(placeholder.value) && !currentValue.value
				? h(
						"div",
						{
							"aria-hidden": "true",
							class:
								"pointer-events-none absolute inset-0 overflow-hidden whitespace-nowrap p-2 text-[length:var(--kit-text-heading)] leading-[var(--kit-leading-body)] text-[var(--kit-fg-tertiary)] md:text-[length:var(--kit-text-body)]",
						},
						placeholder.value.map((segment) =>
							typeof segment === "string"
								? h("span", { key: segment }, segment)
								: h(
										"span",
										{
											key: segment.tag,
											class:
												"mx-[3px] inline-flex h-[22px] items-center rounded-[var(--kit-radius-chip)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-[7px] text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]",
										},
										segment.tag,
									),
						),
					)
				: null;

		const renderSuffix = () =>
			props.suffix
				? h("div", { class: cx("flex shrink-0 items-center gap-2", props.classNames.suffix) }, [
						slots.suffix?.({ components: COMPONENTS }) ?? (props.loading ? [h(LoadingButton)] : [h(SendButton)]),
					])
				: null;

		const renderLayout = (editor: VNode) =>
			props.variant === "workspace"
				? [
						h("div", { class: "flex min-w-0 flex-1 px-3 pt-3" }, [editor]),
						h("div", { class: "flex min-w-0 items-center justify-between gap-3 px-3 pb-3 pt-2" }, [
							h("div", { class: cx("flex min-w-0 flex-1 flex-wrap items-center gap-2", props.classNames.prefix) }, [
								slots.prefix?.(),
							]),
							renderSuffix(),
						]),
					]
				: [
						h("div", { class: "flex min-w-0 items-end gap-2 p-2" }, [
							slots.prefix
								? h("div", { class: cx("flex h-10 shrink-0 items-center", props.classNames.prefix) }, [slots.prefix()])
								: null,
							editor,
							renderSuffix(),
						]),
					];

		return () => {
			const rootClass = cx(
				"relative flex min-w-0 flex-col border border-[var(--kit-composer-border)] shadow-[var(--kit-composer-shadow)] [backdrop-filter:var(--kit-composer-backdrop-filter)]",
				/* workspace 默认高 150（设计定值）：富余由编辑区 flex-1 吸收，正文增长仍按 rows 撑开。 */
				props.variant === "workspace"
					? "min-h-[150px] rounded-[var(--kit-radius-composer)]"
					: "rounded-[var(--kit-radius)]",
				props.disabled ? "bg-[var(--kit-bg-subtle)]" : "bg-[var(--kit-composer-bg)]",
				props.glow && (props.variant === "workspace" ? "kit-sender-glow kit-sender-glow--composer" : "kit-sender-glow"),
				props.className,
				props.classNames.root,
			);
			const editor = h("div", { class: "relative min-w-0 flex-1" }, [renderInput(), renderPlaceholderOverlay()]);
			return h(
				"form",
				{
					ref: rootRef,
					class: rootClass,
					onSubmit: (event: Event) => {
						event.preventDefault();
						submit();
					},
				},
				[
					slots.header?.(),
					...renderLayout(editor),
					slots.footer
						? h("div", { class: cx("border-t border-[var(--kit-border)] px-3 py-2", props.classNames.footer) }, [
								slots.footer({ components: COMPONENTS }),
							])
						: null,
					props.glow
						? h("span", { "aria-hidden": "true", class: "kit-sender-glow-halo" }, [
								h("span", { class: "kit-sender-glow-halo-band" }),
							])
						: null,
				],
			);
		};
	},
});

export const SenderHeader = defineComponent({
	name: "SenderHeader",
	props: {
		title: { type: String, default: undefined },
		open: { type: Boolean, default: false },
		closable: { type: Boolean, default: true },
		className: { type: String, default: undefined },
	},
	emits: ["update:open"],
	setup(props, { slots, emit }) {
		const strings = computed(() => resolveStrings(senderStrings, useKitLocale()));
		return () => {
			if (!props.open) return null;
			return h("div", { class: cx("min-w-0 border-b border-[var(--kit-border-subtle)]", props.className) }, [
				props.title || props.closable
					? h(
							"div",
							{
								class:
									"flex items-center justify-between gap-2 px-3 pt-2.5 text-[length:var(--kit-text-label)] font-medium text-[var(--kit-fg)]",
							},
							[
								h("span", null, props.title),
								props.closable
									? h(
											"button",
											{
												type: "button",
												"aria-label": strings.value.collapseLabel,
												onClick: () => emit("update:open", false),
												class:
													"rounded px-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)]",
											},
											"✕",
										)
									: null,
							],
						)
					: null,
				h(
					"div",
					{
						class:
							"max-h-[min(var(--kit-composer-pane-max-height),calc(var(--kit-viewport-height,100dvh)/5))] overflow-y-auto overscroll-contain p-3",
					},
					[slots.default?.()],
				),
			]);
		};
	},
});
