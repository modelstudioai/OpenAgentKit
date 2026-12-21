import { DialogClose, DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { computed, defineComponent, h, nextTick, onMounted, type PropType, ref } from "vue";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import promptDialogStrings, { type PromptDialogStrings } from "./strings.ts";

export { type PromptDialogStrings, promptDialogStrings };

/** 单输入确认弹窗（Dialog 语义，设计稿 Solution 240:23473「重命名任务」）：标题 + 预填输入 +
 * 取消/确认，改值类场景用；破坏性确认走 ConfirmDialog（AlertDialog 语义）。
 * 与 SessionList 行内编辑同一约定：去空白，清空或同值视为未变更。 */
export const PromptDialog = defineComponent({
	name: "PromptDialog",
	props: {
		title: { type: String, required: true },
		initialValue: { type: String, default: "" },
		placeholder: { type: String, default: undefined },
		busy: { type: Boolean, default: false },
		onConfirm: { type: Function as PropType<(value: string) => void>, required: true },
		onCancel: { type: Function as PropType<() => void>, required: true },
		strings: { type: Object as () => Partial<PromptDialogStrings>, default: undefined },
	},
	setup(props) {
		const strings = computed(() => resolveStrings(promptDialogStrings, useKitLocale(), props.strings));
		const container = ref<HTMLElement | null>(null);
		const ready = ref(false);
		const inputRef = ref<HTMLInputElement | null>(null);
		const value = ref(props.initialValue);
		let opener: HTMLElement | null = null;
		onMounted(() => {
			ready.value = true;
		});
		const focusInput = () => {
			inputRef.value?.focus();
			inputRef.value?.select();
		};
		const normalized = computed(() => value.value.trim());
		const unchanged = computed(() => normalized.value === "" || normalized.value === props.initialValue.trim());
		const confirm = () => {
			if (props.busy || unchanged.value) return;
			props.onConfirm(normalized.value);
		};

		return () => {
			const scope = container.value;
			return h("div", { ref: container, class: "contents" }, [
				h(
					DialogRoot,
					{
						open: true,
						"onUpdate:open": (open: boolean) => {
							if (!open && !props.busy) props.onCancel();
						},
					},
					() =>
						ready.value && scope
							? h(DialogPortal, { to: scope }, () =>
									h(
										DialogOverlay,
										{ class: "fixed inset-0 z-50 grid place-items-center bg-[var(--kit-overlay)] p-4" },
										() =>
											h(
												DialogContent,
												{
													class:
														"flex max-h-[85vh] w-full max-w-[416px] flex-col rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-5 text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)]",
													onEscapeKeyDown: (event: Event) => event.preventDefault(),
													onKeydown: (event: KeyboardEvent) => {
														if (event.key !== "Escape") return;
														event.preventDefault();
														event.stopPropagation();
														if (!props.busy) props.onCancel();
													},
													onOpenAutoFocus: (event: Event) => {
														event.preventDefault();
														const focused = scope.ownerDocument.activeElement;
														opener = focused instanceof HTMLElement ? focused : null;
														nextTick(focusInput);
													},
													onCloseAutoFocus: (event: Event) => {
														event.preventDefault();
														if (opener?.isConnected) opener.focus({ preventScroll: true });
													},
												},
												() => [
													h(
														DialogTitle,
														{ class: "shrink-0 text-[length:var(--kit-text-heading)] font-semibold" },
														() => props.title,
													),
													h("input", {
														ref: inputRef,
														type: "text",
														value: value.value,
														placeholder: props.placeholder,
														"aria-label": strings.value.inputAria,
														onInput: (event: Event) => {
															value.value = (event.target as HTMLInputElement).value;
														},
														onKeydown: (event: KeyboardEvent) => {
															if (event.key !== "Enter") return;
															event.preventDefault();
															confirm();
														},
														class:
															"mt-3 h-9 w-full shrink-0 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 text-[length:var(--kit-text-label)] outline-none placeholder:text-[var(--kit-fg-muted)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]",
													}),
													// 设计稿 240:23473：卡片 416 宽 24 圆角 modal 阴影，输入与按钮 36 高 14 圆角，按钮间 12。
													h("div", { class: "mt-4 flex shrink-0 justify-end gap-3" }, [
														h(DialogClose, { asChild: true }, () =>
															h(
																"button",
																{
																	type: "button",
																	disabled: props.busy,
																	class:
																		"inline-flex h-9 items-center justify-center rounded-[var(--kit-radius)] border border-[var(--kit-border)] px-5 text-[length:var(--kit-text-label)]",
																},
																strings.value.cancel,
															),
														),
														h(
															"button",
															{
																type: "button",
																disabled: props.busy || unchanged.value,
																"aria-busy": props.busy,
																onClick: () => confirm(),
																class:
																	"inline-flex h-9 items-center justify-center rounded-[var(--kit-radius)] bg-[var(--kit-accent)] px-5 text-[length:var(--kit-text-label)] font-semibold text-[var(--kit-accent-fg)] disabled:cursor-not-allowed disabled:opacity-50",
															},
															strings.value.confirm,
														),
													]),
												],
											),
									),
								)
							: null,
				),
			]);
		};
	},
});
