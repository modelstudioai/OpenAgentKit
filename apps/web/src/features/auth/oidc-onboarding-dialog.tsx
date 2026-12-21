import type { MemberAuthController } from "@openagentkit/sdk/auth";
import { MemberPasswordSchema, MemberUsernameSchema, type MemberView } from "@openagentkit/sdk/protocol";
import { ErrorState } from "@openagentpack/kit-chat-ui";
import * as Dialog from "@radix-ui/react-dialog";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

const fieldClass =
	"mt-1 block min-h-11 w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";
const buttonClass =
	"min-h-11 w-full rounded-[var(--kit-radius-sm)] px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";

type Action = "bind" | "set" | "change";
type Issue = "usernameRule" | "passwordRule" | "mismatch" | "failed";

function credentialIssue(action: Action, username: string, password: string, confirmation: string): Issue | undefined {
	if (action === "bind") return;
	if (action !== "change" && !MemberUsernameSchema.safeParse(username).success) return "usernameRule";
	if (
		!MemberPasswordSchema.safeParse(password).success ||
		(username && password.toLowerCase().includes(username.toLowerCase()))
	)
		return "passwordRule";
	if (password !== confirmation) return "mismatch";
}

export function OidcOnboardingDialog({
	member,
	onUpdate,
	onLink,
	linkSources,
	pending,
	error,
	onComplete,
	onLogout,
}: {
	member?: MemberView;
	onUpdate?: MemberAuthController["updatePassword"];
	linkSources?: readonly { id: string; label: string }[];
	onLink?: (sourceId?: string) => Promise<void>;
	pending: boolean;
	error: string | null;
	onComplete: MemberAuthController["completeOidcOnboarding"];
	onLogout: () => Promise<void>;
}) {
	const { t } = useTranslation("auth");
	const noticeId = useId();
	const [action, setAction] = useState<Action>();
	const [issue, setIssue] = useState<Issue>();
	const [visible, setVisible] = useState<Record<string, boolean>>({});
	const [working, setWorking] = useState(false);
	const [hideError, setHideError] = useState(false);
	const busy = pending || working;
	const issues = {
		usernameRule: t("onboarding.usernameRule"),
		passwordRule: t("onboarding.passwordRule"),
		mismatch: t("onboarding.mismatch"),
		failed: error ?? t("onboarding.failed"),
	};
	const message = issue ? issues[issue] : hideError ? null : error;
	const primary = `${buttonClass} bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]`;
	const secondary = `${buttonClass} border border-[var(--kit-border)]`;
	const submitLabels = {
		bind: t("onboarding.bindSubmit"),
		set: t("onboarding.set"),
		change: t("onboarding.change"),
	};
	const content = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const dialog = content.current;
		if (!dialog) return;
		if (action) dialog.querySelector("input")?.focus();
		else dialog.querySelector("button")?.focus();
	}, [action]);
	useEffect(() => {
		if (message && content.current) content.current.scrollTop = 0;
	}, [message]);
	function choose(next?: Action) {
		setVisible({});
		setHideError(true);
		setIssue(undefined);
		setAction(next);
	}
	async function run(operation: () => Promise<void>) {
		if (busy) return;
		setWorking(true);
		setIssue(undefined);
		setHideError(false);
		try {
			await operation();
			if (member) await onLogout();
		} catch {
			setIssue("failed");
		} finally {
			setWorking(false);
		}
	}
	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || !action) return;
		const form = event.currentTarget;
		const data = new FormData(form);
		const username = String(data.get("username") ?? (action === "change" ? member?.username : "") ?? "").trim();
		const password = String(data.get("password") ?? "");
		const confirm_password = String(data.get("confirm_password") ?? "");
		const current_password = String(data.get("current_password") ?? "");
		const invalid = credentialIssue(action, username, password, confirm_password);
		if (invalid) return setIssue(invalid);
		for (const field of form.querySelectorAll<HTMLInputElement>("input[data-secret]")) field.value = "";
		setVisible({});
		await run(async () => {
			switch (action) {
				case "bind":
					return onComplete({ action, username, password });
				case "set":
					return onUpdate?.({ action, username, password, confirm_password });
				case "change":
					return onUpdate?.({ action, current_password, password, confirm_password });
			}
		});
	}
	function renderHeader() {
		return (
			<>
				<Dialog.Title className="pr-8 text-[length:var(--kit-text-heading)] font-semibold">
					{t(member ? "onboarding.security" : "onboarding.title")}
				</Dialog.Title>
				<Dialog.Description
					className={`mt-2 mb-5 leading-relaxed break-words text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)] ${!member || member.has_password ? "text-balance" : ""}`}
				>
					{member ? (member.has_password ? member.username : t("onboarding.optional")) : t("onboarding.description")}
				</Dialog.Description>
				{member?.has_password && member.oidc_bound !== undefined && (
					<p className="mb-3">{t(member.oidc_bound ? "onboarding.bound" : "onboarding.unbound")}</p>
				)}
			</>
		);
	}
	function renderForm(action: Action) {
		return (
			<form
				key={action}
				className={action === "bind" && message ? "mt-6" : undefined}
				onSubmit={submit}
				aria-busy={busy}
				onInput={() => {
					setIssue(undefined);
					setHideError(true);
				}}
			>
				<fieldset disabled={busy} className="space-y-3 text-[length:var(--kit-text-label)]">
					<legend className="mb-2 font-medium">{t(`onboarding.${action}`)}</legend>
					{action !== "change" && (
						<label className="block">
							{t("username")}
							<input
								name="username"
								autoComplete={action === "set" ? "off" : "username"}
								required
								className={fieldClass}
							/>
						</label>
					)}
					{action === "set" && <p className="text-[var(--kit-fg-muted)]">{t("onboarding.usernameRule")}</p>}
					{action === "change" && secret("current_password", t("onboarding.current"), true)}
					{secret("password", t(action === "bind" ? "password" : "onboarding.newPassword"), action === "bind")}
					{action !== "bind" && (
						<>
							<p className="text-[var(--kit-fg-muted)]">{t("onboarding.passwordRule")}</p>
							{secret("confirm_password", t("onboarding.confirm"))}
						</>
					)}
					<button type="submit" className={primary}>
						{busy ? t("processing") : submitLabels[action]}
					</button>
				</fieldset>
			</form>
		);
	}
	function renderChoices() {
		return (
			<div className="space-y-3">
				{member ? (
					<>
						{onUpdate && (
							<button
								type="button"
								disabled={busy}
								className={primary}
								onClick={() => choose(member.has_password ? "change" : "set")}
							>
								{t(member.has_password ? "onboarding.change" : "onboarding.set")}
							</button>
						)}
						{onLink &&
							(linkSources ?? [undefined]).map((source) => (
								<button
									key={source?.id ?? "legacy"}
									type="button"
									disabled={busy}
									className={secondary}
									onClick={() => void run(() => onLink(source?.id))}
								>
									{t("onboarding.link")}
									{source && ` · ${source.label}`}
								</button>
							))}
					</>
				) : (
					<>
						<button
							type="button"
							disabled={busy}
							className={primary}
							aria-describedby={noticeId}
							onClick={() => void run(() => onComplete({ action: "enter" }))}
						>
							{busy ? t("processing") : t("onboarding.enter")}
						</button>
						<button type="button" disabled={busy} className={secondary} onClick={() => choose("bind")}>
							{t("onboarding.bind")}
						</button>
						<p
							id={noticeId}
							className="border-t border-[var(--kit-border)] pt-3 text-balance text-[length:var(--kit-text-label)] leading-relaxed text-[var(--kit-fg-muted)]"
						>
							{t("onboarding.warning")}
						</p>
					</>
				)}
			</div>
		);
	}
	function secret(name: string, label: string, current = false) {
		return (
			<div key={name}>
				<label htmlFor={name}>{label}</label>
				<div className="relative">
					<input
						id={name}
						name={name}
						data-secret=""
						type={visible[name] ? "text" : "password"}
						autoComplete={current ? "current-password" : "new-password"}
						maxLength={current ? 128 : undefined}
						required
						className={`${fieldClass} pr-12`}
					/>
					<button
						type="button"
						className="absolute inset-y-0 right-0 grid w-11 place-items-center"
						aria-label={`${t(visible[name] ? "hidePassword" : "showPassword")} · ${label}`}
						aria-pressed={!!visible[name]}
						onClick={() => setVisible({ ...visible, [name]: !visible[name] })}
					>
						<svg
							aria-hidden="true"
							className="size-5"
							viewBox="0 0 24 24"
							stroke="currentColor"
							fill="none"
							strokeWidth="1.5"
						>
							<path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
							<circle cx="12" cy="12" r="3" />
							{visible[name] && <path d="M3 3L21 21" />}
						</svg>
					</button>
				</div>
			</div>
		);
	}
	return (
		<Dialog.Root open onOpenChange={(open) => !open && !busy && void onLogout().catch(() => undefined)}>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 grid grid-rows-[minmax(0,1fr)] place-items-center bg-[var(--kit-overlay)] p-4">
					<Dialog.Content
						ref={content}
						className="relative max-h-full w-full max-w-md overflow-y-auto rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-5 text-[var(--kit-fg)] sm:p-6 shadow-[var(--kit-shadow)]"
						onInteractOutside={(event) => event.preventDefault()}
						onEscapeKeyDown={(event) => busy && event.preventDefault()}
					>
						{renderHeader()}
						{message && <ErrorState hideHeading={action === "bind"} message={message} />}
						{action ? renderForm(action) : renderChoices()}
						{action && (
							<button type="button" disabled={busy} className={`mt-3 ${secondary}`} onClick={() => choose()}>
								{t("onboarding.back")}
							</button>
						)}
						<Dialog.Close asChild>
							<button
								type="button"
								disabled={busy}
								aria-label={t("onboarding.cancel")}
								className="absolute top-3 right-3 grid size-11 place-items-center rounded-[var(--kit-radius-sm)] text-xl text-[var(--kit-fg-muted)] hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]"
							>
								×
							</button>
						</Dialog.Close>
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
