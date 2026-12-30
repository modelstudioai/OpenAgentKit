import {
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogOverlay,
	AlertDialogPortal,
	AlertDialogRoot,
	AlertDialogTitle,
} from "reka-ui";
import { computed, defineComponent, h, onMounted, type PropType, ref } from "vue";
import { XIcon } from "../icons/index.ts";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { ProcessSpinner } from "../process/step/index.ts";
import confirmDialogStrings, { type ConfirmDialogStrings } from "./strings.ts";

export { type ConfirmDialogStrings, confirmDialogStrings };

/** 破坏性/不可逆操作的确认弹窗（AlertDialog 语义，AGENTS.md UI 规范 3）。 */
export const ConfirmDialog = defineComponent({
	name: "ConfirmDialog",
	props: {
		title: { type: String, required: true },
		body: { type: String, required: true },
		confirmLabel: { type: String, default: undefined },
		cancelLabel: { type: String, default: undefined },
		danger: { type: Boolean, default: true },
		busy: { type: Boolean, default: false },
		onConfirm: { type: Function as PropType<() => void>, required: true },
		onCancel: { type: Function as PropType<() => void>, required: true },
		strings: { type: Object as () => Partial<ConfirmDialogStrings>, default: undefined },
	},
	setup(props) {
		const strings = computed(() => resolveStrings(confirmDialogStrings, useKitLocale(), props.strings));
		const container = ref<HTMLElement | null>(null);
		const ready = ref(false);
		let opener: HTMLElement | null = null;
		onMounted(() => {
			ready.value = true;
		});

		return () => {
			const scope = container.value;
			return h("div", { ref: container, class: "contents" }, [
				h(
					AlertDialogRoot,
					{
						open: true,
						"onUpdate:open": (open: boolean) => {
							if (!open && !props.busy) props.onCancel();
						},
					},
					() =>
						ready.value && scope
							? h(AlertDialogPortal, { to: scope }, () =>
									h(
										AlertDialogOverlay,
										{ class: "fixed inset-0 z-50 grid grid-cols-1 place-items-center bg-[var(--kit-overlay)] p-4" },
										() =>
											h(
												AlertDialogContent,
												{
													class:
														"flex max-h-[85dvh] min-w-0 w-full max-w-[480px] flex-col overflow-hidden rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)]",
													onEscapeKeyDown: (event: Event) => event.preventDefault(),
													onKeydown: (event: KeyboardEvent) => {
														if (event.key !== "Escape") return;
														event.preventDefault();
														event.stopPropagation();
														if (!props.busy) props.onCancel();
													},
													onOpenAutoFocus: () => {
														const focused = scope.ownerDocument.activeElement;
														opener = focused instanceof HTMLElement ? focused : null;
													},
													onCloseAutoFocus: (event: Event) => {
														event.preventDefault();
														if (opener?.isConnected) opener.focus({ preventScroll: true });
													},
												},
												() => [
													// 设计稿 622:28896「归档聊天/确认弹窗」：标题行 12/12/20/12 + 32 圆形关闭钮，
													// 描述 14/22，footer 16/20/20，按钮 36 高 14 圆角、间距 12。
													h("div", { class: "flex shrink-0 items-center justify-between gap-8 py-3 pr-3 pl-5" }, [
														h(
															AlertDialogTitle,
															{ class: "text-[length:var(--kit-text-heading)] font-medium leading-6" },
															() => props.title,
														),
														h(AlertDialogCancel, { asChild: true }, () =>
															h(
																"button",
																{
																	type: "button",
																	disabled: props.busy,
																	"aria-label": strings.value.close,
																	class:
																		"grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] disabled:pointer-events-none disabled:opacity-50",
																},
																() => h(XIcon, { size: 20 }),
															),
														),
													]),
													h(
														AlertDialogDescription,
														{
															class:
																"min-h-0 overflow-y-auto whitespace-pre-wrap px-5 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]",
														},
														() => props.body,
													),
													h("div", { class: "flex shrink-0 justify-end gap-2 px-5 pt-4 pb-5 sm:gap-3" }, [
														h(AlertDialogCancel, { asChild: true }, () =>
															h(
																"button",
																{
																	type: "button",
																	disabled: props.busy,
																	class:
																		"inline-flex min-h-9 max-w-[45%] shrink-0 items-center justify-center rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 py-1 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere] sm:px-5 disabled:cursor-not-allowed disabled:opacity-50",
																},
																props.cancelLabel ?? strings.value.cancel,
															),
														),
														h(
															"button",
															{
																type: "button",
																disabled: props.busy,
																"aria-busy": props.busy,
																onClick: () => props.onConfirm(),
																class: `inline-flex min-h-9 min-w-0 items-center justify-center gap-1.5 rounded-[var(--kit-radius)] px-3 text-balance py-1 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere] sm:px-5 font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
																	props.danger
																		? "bg-[var(--kit-danger)] text-[var(--kit-danger-fg)]"
																		: "bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]"
																}`,
															},
															[
																props.busy ? h(ProcessSpinner, { className: "size-4 shrink-0" }) : null,
																h("span", { class: "min-w-0" }, props.confirmLabel ?? strings.value.confirm),
															],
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
