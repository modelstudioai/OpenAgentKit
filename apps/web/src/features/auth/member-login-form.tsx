import {
	loginButtonClass as buttonClass,
	ErrorState,
	LoginFields,
	LoginLayout,
	loginCardClass,
	loginPrimaryButtonClass as primaryButtonClass,
} from "@openagentpack/kit-chat-ui";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { setLocale } from "../../i18n/index.ts";
import { InvalidMemberCredentials } from "../../lib/backend.ts";

import { type Register, type RegistrationIssue, registerMember } from "./registration.ts";

export type LoginFailure = string | InvalidMemberCredentials | null;

interface LoginProps {
	pending: boolean;
	error: LoginFailure;
	onRegister?: Register;
	onLogin?: (input: { username: string; password: string }) => Promise<void>;
	onOidcLogin?: () => Promise<void>;
	locked?: boolean;
	onExit?: () => void;
}

export function MemberLoginForm(props: LoginProps) {
	const { t } = useTranslation("auth");
	return (
		<LoginLayout t={(key) => t(key)} locked={props.locked} language={<LanguageButton />}>
			<LoginCard {...props} />
		</LoginLayout>
	);
}
function LanguageButton() {
	const { t, i18n } = useTranslation(["auth", "common"]);
	const isEn = i18n.resolvedLanguage === "en";
	const nextLocale = isEn ? "zh-CN" : "en";
	const nextLabel = isEn ? t("common:languageSwitcher.zh") : t("common:languageSwitcher.en");
	return (
		<button
			type="button"
			aria-label={t("common:languageSwitcher.switchTo", { language: nextLabel })}
			onClick={() => void setLocale(nextLocale)}
			className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-reduce:transition-none"
		>
			<svg
				aria-hidden="true"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				className="size-3.5"
			>
				<circle cx="12" cy="12" r="9" />
				<path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
			</svg>
			<span>{nextLabel}</span>
		</button>
	);
}

function useCredentials({ pending, onLogin, onRegister, locked }: LoginProps) {
	const [view, setView] = useState<"login" | "register" | "back" | "success">("login");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [confirmation, setConfirmation] = useState("");
	const [issue, setIssue] = useState<RegistrationIssue>();
	const [submitting, setSubmitting] = useState(false);
	const inFlight = useRef(false);
	const form = useRef<HTMLFormElement>(null);
	const canRegister = !!(onRegister && onLogin && !locked);
	const registering = canRegister && view === "register";
	const busy = pending || submitting;
	useEffect(() => {
		if (view === "login") return;
		form.current?.querySelector<HTMLInputElement>(view === "success" ? "#login-password" : "#login-username")?.focus();
	}, [view]);
	function switchTo(next: typeof view) {
		setView(next);
		setIssue(undefined);
		setPassword("");
		setConfirmation("");
	}
	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy || inFlight.current || !onLogin) return;
		if (registering && onRegister) {
			inFlight.current = true;
			setSubmitting(true);
			try {
				const problem = await registerMember(onRegister, { username, password, confirm_password: confirmation });
				if (problem) return setIssue(problem);
				setUsername(username.trim().toLowerCase());
				switchTo("success");
			} finally {
				inFlight.current = false;
				setSubmitting(false);
			}
			return;
		}
		setView("login");
		await onLogin({ username: username.trim(), password })
			.catch(() => undefined)
			.finally(() => setPassword(""));
	}
	return {
		registering,
		canRegister,
		form,
		busy,
		switchTo,
		submit,
		issue,
		view,
		username,
		password,
		confirmation,
		setUsername,
		setPassword,
		setConfirmation,
	};
}

type Credentials = ReturnType<typeof useCredentials>;

function LoginCard(props: LoginProps) {
	const { error } = props;
	const state = useCredentials(props);
	const { form, submit, registering, view, issue, busy } = state;
	const { t } = useTranslation(["auth", "common"]);
	const failure = error instanceof InvalidMemberCredentials ? t("common:serverErrors.invalidCredentials") : error;
	const message = issue ? t(issue) : view === "login" && failure;
	return (
		<form ref={form} aria-labelledby="member-login-heading" className={loginCardClass} onSubmit={submit}>
			<LoginHeading {...props} registering={registering} success={view === "success"} />
			{message && <ErrorState hideHeading message={message} />}
			<fieldset
				key={registering ? "register" : "login"}
				disabled={busy}
				className="mx-auto w-full min-w-0 max-w-sm space-y-5"
			>
				<legend className="sr-only">{t(registering ? "registration.title" : "legend")}</legend>
				{props.onLogin && (
					<LoginFields
						t={(key) => t(key)}
						state={{ ...state, registrationText: (key) => t(key) }}
						dual={!!props.onOidcLogin}
					/>
				)}
				<OtherActions {...props} state={state} />
			</fieldset>
		</form>
	);
}

function LoginHeading({
	onOidcLogin,
	onLogin,
	locked,
	registering,
	success,
}: LoginProps & { registering: boolean; success: boolean }) {
	const { t } = useTranslation("auth");
	const description = registering
		? "registration.description"
		: success
			? "registration.success"
			: !onLogin && !onOidcLogin
				? "noLogin"
				: null;
	return (
		<header className="text-center">
			<h1
				id="member-login-heading"
				className={
					locked || registering
						? "text-3xl font-medium leading-snug"
						: "mx-auto w-fit whitespace-nowrap text-4xl font-medium leading-snug"
				}
			>
				{t(registering ? "registration.title" : locked ? "desktopLocked" : "heading")}
			</h1>
			{description && (
				<p role="status" className="mt-3 text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg-muted)]">
					{t(description)}
				</p>
			)}
		</header>
	);
}

function OtherActions({ onOidcLogin, onExit, onLogin, pending, state }: LoginProps & { state: Credentials }) {
	const { registering, canRegister, switchTo } = state;
	const { t } = useTranslation("auth");
	return (
		<>
			{!registering && onOidcLogin && (
				<button
					type="button"
					aria-busy={pending}
					className={
						onLogin ? `${buttonClass} border border-[var(--kit-border)] text-[var(--kit-fg)]` : primaryButtonClass
					}
					onClick={() => {
						switchTo("login");
						void onOidcLogin().catch(() => undefined);
					}}
				>
					{t("oidcSubmit")}
				</button>
			)}
			{canRegister && (
				<p className="text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">
					{!registering && t("registration.prompt")}
					<button
						type="button"
						className="cursor-pointer px-1 py-1 font-medium text-[var(--kit-fg)] underline-offset-4 hover:underline disabled:cursor-not-allowed"
						onClick={() => switchTo(registering ? "back" : "register")}
					>
						{t(registering ? "registration.back" : "registration.open")}
					</button>
				</p>
			)}
			{onExit && (
				<button type="button" className={buttonClass} onClick={onExit}>
					{t("logout")}
				</button>
			)}
		</>
	);
}
