import * as ToastPrimitive from "@radix-ui/react-toast";
import { cva } from "class-variance-authority";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import toastStrings, { type ToastStrings } from "./strings.ts";

const toast = cva(
	"pointer-events-auto flex max-w-full items-center gap-[var(--kit-space-2)] rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-[var(--kit-space-4)] py-[var(--kit-space-2)] text-[length:var(--kit-text-label)] text-[var(--kit-fg)] shadow-[var(--kit-shadow)] [animation:var(--kit-animate-overlay-in)] motion-reduce:animate-none",
);

export interface ToastProps {
	message: string;
	onDismiss: () => void;
	strings?: Partial<ToastStrings>;
}

/** 挂载后显示一次成功提示，关闭时通知调用方卸载。 */
export function Toast({ message, onDismiss, strings }: ToastProps) {
	const labels = resolveStrings(toastStrings, useKitLocale(), strings);
	return (
		<ToastPrimitive.Provider label={labels.notification}>
			<ToastPrimitive.Root
				data-testid="kit-toast"
				className={toast()}
				onOpenChange={(open) => {
					if (!open) onDismiss();
				}}
			>
				<span aria-hidden="true" className="size-[var(--kit-space-2)] shrink-0 rounded-full bg-[var(--kit-success)]" />
				<ToastPrimitive.Title className="min-w-0 break-words">{message}</ToastPrimitive.Title>
			</ToastPrimitive.Root>
			<ToastPrimitive.Viewport
				className="pointer-events-none fixed inset-x-0 top-[var(--kit-space-4)] z-50 m-0 flex list-none justify-center px-[var(--kit-space-4)]"
				label={labels.viewport}
			/>
		</ToastPrimitive.Provider>
	);
}
