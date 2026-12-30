import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { useRef, useState } from "react";
import { XIcon } from "../icons/index.tsx";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { ProcessSpinner } from "../process/step/index.tsx";
import confirmDialogStrings, { type ConfirmDialogStrings } from "./strings.ts";

/** 破坏性/不可逆操作的确认弹窗（AlertDialog 语义，AGENTS.md UI 规范 3）。 */
export function ConfirmDialog({
	title,
	body,
	confirmLabel,
	cancelLabel,
	danger = true,
	busy = false,
	onConfirm,
	onCancel,
	strings: stringsOverride,
}: {
	title: string;
	body: string;
	confirmLabel?: string;
	cancelLabel?: string;
	danger?: boolean;
	busy?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ConfirmDialogStrings>;
}) {
	const strings = resolveStrings(confirmDialogStrings, useKitLocale(), stringsOverride);
	const [container, setContainer] = useState<HTMLDivElement | null>(null);
	// 关闭时先切 open 让 Radix 播完退场动画，动画结束（onCloseAutoFocus）后再通知调用方卸载。
	const [open, setOpen] = useState(true);
	const opener = useRef<HTMLElement | null>(null);
	const cancelPending = useRef(false);
	const requestCancel = () => {
		if (busy) return;
		cancelPending.current = true;
		setOpen(false);
	};
	return (
		<div ref={setContainer} className="contents">
			<AlertDialog.Root
				open={open}
				onOpenChange={(next) => {
					if (!next) requestCancel();
				}}
			>
				{/* 保留调用方的主题作用域，也让嵌套确认层属于外层表单弹窗。 */}
				{container ? (
					<AlertDialog.Portal container={container}>
						<AlertDialog.Overlay className="fixed inset-0 z-50 grid grid-cols-1 place-items-center bg-[var(--kit-overlay)] p-4 data-[state=closed]:[animation:var(--kit-animate-overlay-out)] data-[state=open]:[animation:var(--kit-animate-overlay-in)]">
							<AlertDialog.Content
								className="flex max-h-[85dvh] min-w-0 w-full max-w-[480px] flex-col overflow-hidden rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] data-[state=closed]:[animation:var(--kit-animate-dialog-out)] data-[state=open]:[animation:var(--kit-animate-dialog-in)]"
								onEscapeKeyDown={(event) => event.preventDefault()}
								onKeyDown={(event) => {
									if (event.key !== "Escape") return;
									// 焦点可能先于 Radix 的 document 监听就绪；同步处理，避免嵌套层漏接 Escape。
									event.preventDefault();
									event.stopPropagation();
									requestCancel();
								}}
								onOpenAutoFocus={() => {
									const focused = container.ownerDocument.activeElement;
									opener.current = focused instanceof HTMLElement ? focused : null;
								}}
								onCloseAutoFocus={(event) => {
									// 兼容条件渲染的既有调用方：没有 Radix Trigger，需自行还原焦点。
									event.preventDefault();
									if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
									if (cancelPending.current) {
										cancelPending.current = false;
										onCancel();
									}
								}}
							>
								{/* 设计稿 622:28896「归档聊天/确认弹窗」：标题行 12/12/20/12 + 32 圆形关闭钮，
									描述 14/22，footer 16/20/20，按钮 36 高 14 圆角、间距 12。 */}
								<div className="flex shrink-0 items-center justify-between gap-8 py-3 pr-3 pl-5">
									<AlertDialog.Title className="text-[length:var(--kit-text-heading)] font-medium leading-6">
										{title}
									</AlertDialog.Title>
									<AlertDialog.Cancel asChild>
										<button
											type="button"
											disabled={busy}
											aria-label={strings.close}
											className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] disabled:pointer-events-none disabled:opacity-50"
										>
											<XIcon size={20} />
										</button>
									</AlertDialog.Cancel>
								</div>
								<AlertDialog.Description className="min-h-0 overflow-y-auto whitespace-pre-wrap px-5 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] text-[var(--kit-fg-muted)] [overflow-wrap:anywhere]">
									{body}
								</AlertDialog.Description>
								<div className="flex shrink-0 justify-end gap-2 px-5 pt-4 pb-5 sm:gap-3">
									<AlertDialog.Cancel asChild>
										<button
											type="button"
											disabled={busy}
											className="inline-flex min-h-9 max-w-[45%] shrink-0 items-center justify-center rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 py-1 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere] sm:px-5 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
										>
											{cancelLabel ?? strings.cancel}
										</button>
									</AlertDialog.Cancel>
									<button
										type="button"
										disabled={busy}
										aria-busy={busy}
										onClick={() => {
											if (busy || !open) return;
											onConfirm();
										}}
										className={`inline-flex min-h-9 min-w-0 items-center justify-center gap-1.5 rounded-[var(--kit-radius)] px-3 text-balance py-1 text-[length:var(--kit-text-base)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere] sm:px-5 font-semibold transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${
											danger
												? "bg-[var(--kit-danger)] text-[var(--kit-danger-fg)] hover:bg-[color-mix(in_srgb,var(--kit-danger)_85%,black)]"
												: "bg-[var(--kit-accent)] text-[var(--kit-accent-fg)] hover:bg-[color-mix(in_srgb,var(--kit-accent)_80%,white)]"
										}`}
									>
										{busy && <ProcessSpinner className="size-4 shrink-0" />}
										<span className="min-w-0">{confirmLabel ?? strings.confirm}</span>
									</button>
								</div>
							</AlertDialog.Content>
						</AlertDialog.Overlay>
					</AlertDialog.Portal>
				) : null}
			</AlertDialog.Root>
		</div>
	);
}
