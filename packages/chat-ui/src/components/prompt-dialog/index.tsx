import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useRef, useState } from "react";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import promptDialogStrings, { type PromptDialogStrings } from "./strings.ts";

export interface PromptDialogProps {
	title: string;
	/** 预填值：挂载即写入输入框并全选，重命名场景直接改文字后保存即可。 */
	initialValue?: string;
	placeholder?: string;
	busy?: boolean;
	/** 确认回调：入参为去空白后的输入值；空值或与预填相同（同值=取消）时确认不可用。 */
	onConfirm: (value: string) => void;
	onCancel: () => void;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<PromptDialogStrings>;
}

/** 单输入确认弹窗（Dialog 语义，设计稿 Solution 240:23473「重命名任务」）：标题 + 预填输入 +
 * 取消/确认，改值类场景用；破坏性确认走 ConfirmDialog（AlertDialog 语义）。
 * 与 SessionList 行内编辑同一约定：去空白，清空或同值视为未变更。 */
export function PromptDialog({
	title,
	initialValue = "",
	placeholder,
	busy = false,
	onConfirm,
	onCancel,
	strings: stringsOverride,
}: PromptDialogProps) {
	const strings = resolveStrings(promptDialogStrings, useKitLocale(), stringsOverride);
	const [container, setContainer] = useState<HTMLDivElement | null>(null);
	const opener = useRef<HTMLElement | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const [value, setValue] = useState(initialValue);
	// 输入框经 portal 二段渲染才挂载，ref callback 在挂载瞬间聚焦全选，早于任何 effect 时机。
	// 必须 useCallback 固定身份：内联函数 ref 每次重渲染都会 detach/reattach，select() 会在
	// 每次输入后重新全选，下一个字符把选区整体替换（输入框吞字）。
	const attachInput = useCallback((element: HTMLInputElement | null) => {
		inputRef.current = element;
		element?.focus();
		element?.select();
	}, []);
	const normalized = value.trim();
	const unchanged = normalized === "" || normalized === initialValue.trim();
	const confirm = () => {
		if (busy || unchanged) return;
		onConfirm(normalized);
	};
	return (
		<div ref={setContainer} className="contents">
			<Dialog.Root open onOpenChange={(open) => !open && !busy && onCancel()}>
				{/* 保留调用方的主题作用域，也让嵌套弹窗属于外层表单弹窗。 */}
				{container ? (
					<Dialog.Portal container={container}>
						<Dialog.Overlay className="fixed inset-0 z-50 grid place-items-center bg-[var(--kit-overlay)] p-4">
							<Dialog.Content
								aria-describedby={undefined}
								data-testid="prompt-dialog"
								className="flex max-h-[85vh] w-full max-w-[416px] flex-col rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-5 text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)]"
								onEscapeKeyDown={(event) => event.preventDefault()}
								onKeyDown={(event) => {
									if (event.key !== "Escape") return;
									// 焦点可能先于 Radix 的 document 监听就绪；同步处理，避免嵌套层漏接 Escape。
									event.preventDefault();
									event.stopPropagation();
									if (!busy) onCancel();
								}}
								onOpenAutoFocus={(event) => {
									event.preventDefault();
									const focused = container.ownerDocument.activeElement;
									opener.current = focused instanceof HTMLElement ? focused : null;
								}}
								onCloseAutoFocus={(event) => {
									// 兼容条件渲染的既有调用方：没有 Radix Trigger，需自行还原焦点。
									event.preventDefault();
									if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
								}}
							>
								<Dialog.Title className="shrink-0 text-[length:var(--kit-text-heading)] font-semibold">
									{title}
								</Dialog.Title>
								<input
									ref={attachInput}
									data-testid="prompt-dialog-input"
									type="text"
									value={value}
									onChange={(event) => setValue(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											confirm();
										}
									}}
									placeholder={placeholder}
									aria-label={strings.inputAria}
									className="mt-3 h-9 w-full shrink-0 rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 text-[length:var(--kit-text-label)] outline-none placeholder:text-[var(--kit-fg-muted)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
								/>
								{/* 设计稿 240:23473：卡片 416 宽 24 圆角 modal 阴影，输入与按钮 36 高 14 圆角，按钮间 12。 */}
								<div className="mt-4 flex shrink-0 justify-end gap-3">
									<Dialog.Close asChild>
										<button
											type="button"
											disabled={busy}
											className="inline-flex h-9 items-center justify-center rounded-[var(--kit-radius)] border border-[var(--kit-border)] px-5 text-[length:var(--kit-text-label)]"
										>
											{strings.cancel}
										</button>
									</Dialog.Close>
									<button
										type="button"
										disabled={busy || unchanged}
										aria-busy={busy}
										onClick={confirm}
										className="inline-flex h-9 items-center justify-center rounded-[var(--kit-radius)] bg-[var(--kit-accent)] px-5 text-[length:var(--kit-text-label)] font-semibold text-[var(--kit-accent-fg)] disabled:cursor-not-allowed disabled:opacity-50"
									>
										{strings.confirm}
									</button>
								</div>
							</Dialog.Content>
						</Dialog.Overlay>
					</Dialog.Portal>
				) : null}
			</Dialog.Root>
		</div>
	);
}
