import type { MemberAuthController } from "@openagentkit/sdk/auth";
import {
	type MemberOidcProfile,
	MemberPasswordSchema,
	MemberUsernameSchema,
	type MemberView,
} from "@openagentkit/sdk/protocol";
import { ErrorState } from "@openagentpack/kit-chat-ui";
import * as Dialog from "@radix-ui/react-dialog";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

const fieldClass =
	"mt-1 block min-h-11 w-full rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)]";
const buttonClass =
	"min-h-11 w-full rounded-[var(--kit-radius-sm)] px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";

type Action = "create" | "bind" | "set" | "change";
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
	profile,
	member,
	onUpdate,
	onLink,
	pending,
	error,
	onComplete,
	onLogout,
	onRetry,
}: {
	profile?: MemberOidcProfile;
	member?: MemberView;
	onUpdate?: MemberAuthController["updatePassword"];
	onLink?: () => Promise<void>;
	pending: boolean;
	error: string | null;
	onComplete: MemberAuthController["completeOidcOnboarding"];
	onLogout: () => Promise<void>;
	onRetry?: () => Promise<void>;
}) {
	const { t } = useTranslation("auth");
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
		create: t("onboarding.createSubmit"),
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
		const username = String(data.get("username") ?? member?.username ?? "").trim();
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
				case "create":
					return onComplete({ action, username, password, confirm_password });
				case "set":
					return onUpdate?.({ action, username, password, confirm_password });
				case "change":
					return onUpdate?.({ action, current_password, password, confirm_password });
			}
		});
	}
	function renderIdentity() {
		return (
			<>
				<Dialog.Title className="text-[length:var(--kit-text-heading)] font-semibold">
					{t(member ? "onboarding.security" : "onboarding.title")}
				</Dialog.Title>
				<Dialog.Description className="my-3 break-all text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
					{member ? member.username : t("onboarding.description")}
				</Dialog.Description>
				{profile && (
					<div className="mb-4 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 break-all">
						<strong>{t("onboarding.identity")}</strong>
						{Array.from(
							new Set([profile.display_name, profile.preferred_username, profile.email, profile.subject]),
						).map(
							(value) =>
								value && (
									<bdi key={value} className="block">
										{value}
									</bdi>
								),
						)}
					</div>
				)}
				{member && member.oidc_bound !== undefined && (
					<p className="mb-3">{t(member.oidc_bound ? "onboarding.bound" : "onboarding.unbound")}</p>
				)}
			</>
		);
	}
	function renderForm(action: Action) {
		return (
			<form
				key={action}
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
								autoComplete="username"
								required
								className={fieldClass}
								defaultValue={
									member?.username ??
									(action === "create" ? (profile?.preferred_username ?? profile?.email?.split("@")[0]) : "")
								}
							/>
						</label>
					)}
					{(action === "create" || action === "set") && (
						<p className="text-[var(--kit-fg-muted)]">{t("onboarding.usernameRule")}</p>
					)}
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
						{onLink && (
							<button type="button" disabled={busy} className={secondary} onClick={() => void run(onLink)}>
								{t("onboarding.link")}
							</button>
						)}
					</>
				) : (
					<>
						<button type="button" disabled={busy} className={primary} onClick={() => choose("create")}>
							{t("onboarding.create")}
						</button>
						<button type="button" disabled={busy} className={secondary} onClick={() => choose("bind")}>
							{t("onboarding.bind")}
						</button>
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
						className="relative max-h-full w-full max-w-md overflow-y-auto rounded-[var(--kit-radius)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-6 shadow-[var(--kit-shadow)]"
						onInteractOutside={(event) => event.preventDefault()}
						onEscapeKeyDown={(event) => busy && event.preventDefault()}
					>
						{renderIdentity()}
						{message && <ErrorState message={message} onRetry={!busy && !issue ? onRetry : undefined} />}
						{action ? renderForm(action) : renderChoices()}
						<div className="mt-3 flex gap-2">
							{action && (
								<button type="button" disabled={busy} className={secondary} onClick={() => choose()}>
									{t("onboarding.back")}
								</button>
							)}
							<Dialog.Close asChild>
								<button type="button" disabled={busy} className={buttonClass}>
									{t("onboarding.cancel")}
								</button>
							</Dialog.Close>
						</div>
					</Dialog.Content>
				</Dialog.Overlay>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
