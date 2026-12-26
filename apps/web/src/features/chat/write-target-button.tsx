import type { WriteTarget } from "@openagentkit/sdk/protocol";
import { PillButton } from "@openagentpack/kit-chat-ui";
import * as Dialog from "@radix-ui/react-dialog";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { parseWriteTarget, type WriteMode, writeModeLabels, writeModes } from "../../lib/local-tools.ts";

export function WriteTargetButton({
	value,
	preview,
	onChange,
	locked,
}: {
	value?: WriteTarget;
	preview?: WriteTarget;
	onChange: (next?: WriteTarget) => void;
	locked?: boolean;
}) {
	const { t } = useTranslation("chat");
	const [open, setOpen] = useState(false);
	const [mode, setMode] = useState<WriteMode>("normal");
	const [path, setPath] = useState("");
	const name = useId();
	const target = parseWriteTarget(mode, path);
	const labels = writeModeLabels(t);
	const shown = value ?? preview;
	const label = shown ? labels[shown.location][0] : t("writeTarget.trigger");
	const hint = shown?.source === "inferred" ? t("writeTarget.inferred") : undefined;
	function show(next: boolean) {
		if (next) {
			setMode(value?.location ?? "normal");
			setPath(value?.path ?? "");
		}
		setOpen(next);
	}
	return (
		<Dialog.Root open={open && !locked} onOpenChange={show}>
			<Dialog.Trigger asChild>
				<PillButton
					data-testid="write-target-trigger"
					disabled={locked}
					title={shown?.path}
					aria-label={[t("writeTarget.title"), hint, label, shown?.path].filter(Boolean).join(" · ")}
					className="@max-xs/composer:gap-1! @max-xs/composer:px-1.5! @max-xs/composer:text-[length:var(--kit-text-caption)]!"
				>
					<span className={shown ? "text-[var(--kit-accent)]" : undefined}>
						{[hint, label, shown?.path?.split("/").at(-1)].filter(Boolean).join(" · ")}
					</span>
				</PillButton>
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-[var(--kit-overlay)] p-3 sm:p-4 data-[state=open]:[animation:var(--kit-animate-overlay-in)]">
					<Dialog.Content className="grid max-h-[90dvh] w-full min-w-0 max-w-md gap-3 overflow-auto overscroll-contain rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-4 text-[length:var(--kit-text-label)] text-[var(--kit-fg)] shadow-[var(--kit-shadow-modal)] [overflow-wrap:anywhere] sm:p-5">
						<Dialog.Title className="text-[length:var(--kit-text-heading)] font-medium">
							{t("writeTarget.title")}
						</Dialog.Title>
						<Dialog.Description className="text-[var(--kit-fg-muted)]">
							{t("writeTarget.description")}
						</Dialog.Description>
						{mode === "normal" && hint && (
							<p className="text-[var(--kit-accent)]">
								{shown?.location === "confirm"
									? t("writeTarget.choose")
									: [hint, label, shown?.path].filter(Boolean).join(" · ")}
							</p>
						)}
						<fieldset className="grid gap-1">
							{writeModes.map((item) => (
								<label
									key={item}
									className="flex cursor-pointer items-start gap-2 rounded-[var(--kit-radius-sm)] p-2 hover:bg-[var(--kit-bg-subtle)] has-checked:bg-[var(--kit-bg-subtle)]"
								>
									<input
										type="radio"
										name={name}
										value={item}
										checked={mode === item}
										className="mt-1 accent-[var(--kit-accent)]"
										onChange={() => {
											setMode(item);
											setPath(shown?.location === item ? (shown.path ?? "") : "");
										}}
									/>
									<span className="grid gap-1">
										<span className="font-medium">{labels[item][0]}</span>
										<span className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
											{labels[item][1]}
										</span>
									</span>
								</label>
							))}
						</fieldset>
						{(mode === "cloud" || mode === "local") && (
							<label className="grid gap-1">
								{t("writeTarget.path")}
								<input
									className="h-10 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]"
									value={path}
									aria-invalid={target === null}
									autoComplete="off"
									spellCheck={false}
									onChange={(event) => setPath(event.target.value)}
								/>
								<span className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
									{t(mode === "cloud" ? "writeTarget.cloudPath" : "writeTarget.localPath")}
								</span>
								{target === null && (
									<span role="alert" className="text-[var(--kit-danger)]">
										{t("writeTarget.invalidPath")}
									</span>
								)}
							</label>
						)}
						<div className="kit-approval-actions">
							<Dialog.Close asChild>
								<button type="button">{t("writeTarget.cancel")}</button>
							</Dialog.Close>
							<button
								type="button"
								className="kit-approval-primary"
								disabled={locked || target === null}
								onClick={() => {
									if (target === null || locked) return;
									onChange(target);
									setOpen(false);
								}}
							>
								{t("writeTarget.save")}
							</button>
						</div>
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
