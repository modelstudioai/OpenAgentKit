import type { MemberAuthController } from "@openagentkit/sdk/auth";
import { ErrorState } from "@openagentpack/kit-chat-ui";
import * as Dialog from "@radix-ui/react-dialog";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";

const fieldClass =
	"mt-1 block min-h-11 w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";
const buttonClass =
	"min-h-11 w-full rounded-[var(--kit-radius-sm)] px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";

export function OidcOnboardingDialog({
	pending,
	error,
	onComplete,
	onLogout,
	onRetry,
}: {
	pending: boolean;
	error: string | null;
	onComplete: MemberAuthController["completeOidcOnboarding"];
	onLogout: () => Promise<void>;
	onRetry?: () => Promise<void>;
}) {
	const { t } = useTranslation("auth");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	function bind(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (pending) return;
		setPassword("");
		void onComplete({ action: "bind", username: username.trim(), password }).catch(() => undefined);
	}
	return (
		<Dialog.Root open onOpenChange={(open) => !open && !pending && void onLogout().catch(() => undefined)}>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 grid place-items-center bg-[var(--kit-overlay)] p-4">
					<Dialog.Content
						className="relative max-h-full w-full max-w-md overflow-y-auto rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-6 shadow-[var(--kit-shadow)]"
						onInteractOutside={(event) => event.preventDefault()}
						onEscapeKeyDown={(event) => pending && event.preventDefault()}
					>
						<Dialog.Title className="pr-10 text-[length:var(--kit-text-heading)] font-semibold">
							{t("onboarding.title")}
						</Dialog.Title>
						<Dialog.Description className="my-3 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
							{t("onboarding.description")}
						</Dialog.Description>
						{error && <ErrorState message={error} onRetry={!pending ? onRetry : undefined} />}
						<form onSubmit={bind} aria-busy={pending}>
							<fieldset disabled={pending} className="space-y-3 text-[length:var(--kit-text-label)]">
								<legend className="sr-only">{t("legend")}</legend>
								<label className="block">
									{t("username")}
									<input
										className={fieldClass}
										name="username"
										autoComplete="username"
										maxLength={32}
										value={username}
										onChange={(event) => setUsername(event.target.value)}
										required
									/>
								</label>
								<label className="block">
									{t("password")}
									<input
										className={fieldClass}
										name="password"
										type="password"
										autoComplete="current-password"
										maxLength={128}
										value={password}
										onChange={(event) => setPassword(event.target.value)}
										required
									/>
								</label>
								<button type="submit" className={`${buttonClass} bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]`}>
									{t("onboarding.bind")}
								</button>
								<button
									type="button"
									className={`${buttonClass} border border-[var(--kit-border)]`}
									onClick={() => void onComplete({ action: "skip" }).catch(() => undefined)}
								>
									{t("onboarding.skip")}
								</button>
							</fieldset>
						</form>
						<Dialog.Close asChild>
							<button
								type="button"
								aria-label={t("logout")}
								title={t("logout")}
								disabled={pending}
								className="absolute top-2 right-2 grid size-11 place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]"
							>
								<svg
									aria-hidden="true"
									className="size-4"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth="2"
								>
									<path d="m6 6 12 12M6 18 18 6" strokeLinecap="round" />
								</svg>
							</button>
						</Dialog.Close>
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
