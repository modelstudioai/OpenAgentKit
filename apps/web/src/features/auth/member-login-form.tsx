import { ErrorState, PreviewIcon } from "@openagentpack/kit-chat-ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { setLocale } from "../../i18n/index.ts";
import { InvalidMemberCredentials } from "../../lib/backend.ts";
import { LoginHero } from "./login-hero.tsx";

const fieldClass =
	"mt-2 block min-h-11 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 py-2.5 text-[length:var(--kit-text-heading)] transition-colors focus-visible:border-[var(--kit-focus)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";
const buttonClass =
	"flex min-h-11 w-full items-center justify-center gap-2 rounded-[var(--kit-radius-sm)] px-4 py-2.5 text-[length:var(--kit-text-base)] font-medium transition-opacity enabled:hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
const primaryButtonClass = `${buttonClass} bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]`;

export type LoginFailure = string | InvalidMemberCredentials | null;

interface LoginProps {
	pending: boolean;
	error: LoginFailure;
	onLogin?: (input: { username: string; password: string }) => Promise<void>;
	onOidcLogin?: () => Promise<void>;
	locked?: boolean;
	onExit?: () => void;
}

export function MemberLoginForm({ pending, error, onLogin, onOidcLogin, locked = false, onExit }: LoginProps) {
	const { t, i18n } = useTranslation(["auth", "common"]);
	const isEn = i18n.resolvedLanguage === "en";
	const nextLocale = isEn ? "zh-CN" : "en";
	const nextLabel = isEn ? t("common:languageSwitcher.zh") : t("common:languageSwitcher.en");
	const description = t(onOidcLogin ? (onLogin ? "dualIntro" : "oidcIntro") : onLogin ? "intro" : "noLogin");
	return (
		/* 两栏登录页：lg（1024px）以上才分栏，以下只保留右栏表单，与参考页断点一致。 */
		<main className={locked ? "grid min-h-full min-w-0" : "grid min-h-full min-w-0 lg:grid-cols-2"}>
			{!locked && <LoginHero />}
			<div className="grid min-h-full min-w-0 place-items-center px-4 py-8 sm:px-6">
				<LoginFields pending={pending} onLogin={onLogin} onOidcLogin={onOidcLogin} onExit={onExit}>
					<button
						type="button"
						aria-label={t("common:languageSwitcher.switchTo", { language: nextLabel })}
						onClick={() => void setLocale(nextLocale)}
						className="absolute top-3 right-3 inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-reduce:transition-none"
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
					<header className="text-center">
						<p className="mb-3 text-[length:var(--kit-text-caption)] font-medium text-[var(--kit-fg-muted)]">
							Managed Agent
						</p>
						<h1 id="member-login-heading" className="text-[length:var(--kit-text-display)] font-medium leading-snug">
							{t(locked ? "desktopLocked" : "heading")}
						</h1>
						<p className="mt-3 text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg-muted)]">
							{description}
						</p>
					</header>
					{error && (
						<ErrorState
							hideHeading
							message={error instanceof InvalidMemberCredentials ? t("common:serverErrors.invalidCredentials") : error}
						/>
					)}
				</LoginFields>
			</div>
		</main>
	);
}

function LoginFields({
	pending,
	onLogin,
	onOidcLogin,
	onExit,
	children,
}: Pick<LoginProps, "pending" | "onLogin" | "onOidcLogin" | "onExit"> & { children: ReactNode }) {
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [passwordVisible, setPasswordVisible] = useState(false);
	const { t } = useTranslation("auth");
	const enterpriseButton = onOidcLogin && (
		<button
			type="button"
			aria-busy={pending}
			className={onLogin ? `${buttonClass} border border-[var(--kit-border)] text-[var(--kit-fg)]` : primaryButtonClass}
			onClick={() => {
				setPassword("");
				setPasswordVisible(false);
				void onOidcLogin().catch(() => undefined);
			}}
		>
			{t("oidcSubmit")}
		</button>
	);
	return (
		<form
			aria-labelledby="member-login-heading"
			className="relative w-full min-w-0 max-w-sm space-y-6 rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] p-6 shadow-[var(--kit-shadow)] sm:p-8"
			onSubmit={(event) => {
				event.preventDefault();
				if (pending || !onLogin) return;
				void onLogin({ username: username.trim(), password })
					.catch(() => undefined)
					.finally(() => {
						setPassword("");
						setPasswordVisible(false);
					});
			}}
		>
			{children}
			<fieldset disabled={pending} className="min-w-0 space-y-5">
				<legend className="sr-only">{t("legend")}</legend>
				{onLogin && (
					<>
						<div>
							<label htmlFor="login-username" className="text-[length:var(--kit-text-label)] font-medium">
								{t("username")}
							</label>
							<input
								id="login-username"
								name="username"
								autoComplete="username"
								required
								maxLength={32}
								value={username}
								onChange={(event) => setUsername(event.target.value)}
								className={fieldClass}
							/>
						</div>
						<div>
							<label htmlFor="login-password" className="text-[length:var(--kit-text-label)] font-medium">
								{t("password")}
							</label>
							<div className="relative">
								<input
									id="login-password"
									name="password"
									type={passwordVisible ? "text" : "password"}
									autoComplete="current-password"
									required
									maxLength={128}
									value={password}
									onChange={(event) => setPassword(event.target.value)}
									className={`${fieldClass} pr-12`}
								/>
								<button
									type="button"
									aria-label={t(passwordVisible ? "hidePassword" : "showPassword")}
									onClick={() => setPasswordVisible((visible) => !visible)}
									className="absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed"
								>
									<span className="relative">
										<PreviewIcon size={20} />
										{passwordVisible && (
											<span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px rotate-45 bg-current" />
										)}
									</span>
								</button>
							</div>
						</div>
						<button type="submit" aria-busy={pending} className={primaryButtonClass}>
							{t(pending ? "processing" : onOidcLogin ? "passwordSubmit" : "submit")}
						</button>
					</>
				)}
				{enterpriseButton}
				{onExit && (
					<button type="button" className={buttonClass} onClick={onExit}>
						{t("logout")}
					</button>
				)}
			</fieldset>
		</form>
	);
}
