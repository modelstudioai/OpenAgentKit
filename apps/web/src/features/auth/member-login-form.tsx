import { ErrorState } from "@openagentpack/kit-chat-ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { setLocale } from "../../i18n/index.ts";
import { LoginHero } from "./login-hero.tsx";

const fieldClass =
	"block min-h-11 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 py-2.5 text-[length:var(--kit-text-heading)] transition-colors placeholder:text-[length:var(--kit-text-base)] placeholder:text-[var(--kit-fg-muted)] focus-visible:border-[var(--kit-focus)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";
const buttonClass =
	"flex min-h-11 w-full items-center justify-center gap-2 rounded-[var(--kit-radius-sm)] px-4 py-2.5 text-[length:var(--kit-text-base)] font-medium transition-opacity enabled:hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
const primaryButtonClass = `${buttonClass} bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]`;

/* 密码显隐图标（lucide eye / eye-off 等价形，24 viewBox、1.5 描边、currentColor）。 */
function PasswordEyeIcon({ off }: { off: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="size-4.5"
		>
			{off ? (
				<>
					<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
					<path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
					<path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
					<path d="m2 2 20 20" />
				</>
			) : (
				<>
					<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
					<circle cx="12" cy="12" r="3" />
				</>
			)}
		</svg>
	);
}

export function MemberLoginForm({
	pending,
	error,
	onLogin,
	onOidcLogin,
	onRetry,
}: {
	pending: boolean;
	error: string | null;
	onLogin?: (input: { username: string; password: string }) => Promise<void>;
	onOidcLogin?: () => Promise<void>;
	onRetry: () => Promise<void>;
}) {
	const { t, i18n } = useTranslation(["auth", "common"]);
	const isEn = i18n.resolvedLanguage === "en";
	const nextLocale = isEn ? "zh-CN" : "en";
	const nextLabel = isEn ? t("common:languageSwitcher.zh") : t("common:languageSwitcher.en");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [revealPassword, setRevealPassword] = useState(false);
	return (
		/* 两栏登录页：lg（1024px）以上才分栏（海报 3 : 表单 2），以下只保留右栏表单。
		 * lg 起钉住一屏高：语言切换只改文案不改页高，避免整页出滚动条导致右栏上下抖动。 */
		<main className="grid min-h-full min-w-0 lg:h-full lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:overflow-hidden">
			{/* 语言入口固定在视口右上角，表单独立滚动或文案变长时不随之移动。 */}
			<button
				type="button"
				aria-label={t("common:languageSwitcher.switchTo", { language: nextLabel })}
				onClick={() => void setLocale(nextLocale)}
				className="fixed top-4 right-4 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-reduce:transition-none sm:top-6 sm:right-6"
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
			<LoginHero />
			<div className="grid min-h-full min-w-0 place-items-center px-4 py-16 sm:px-6 lg:min-h-0 lg:overflow-y-auto">
				<form
					aria-labelledby="member-login-heading"
					className="w-full min-w-0 max-w-md space-y-6 rounded-[var(--kit-radius)] bg-[var(--kit-surface)] py-6 sm:py-8"
					onSubmit={(event) => {
						event.preventDefault();
						if (pending || !onLogin) return;
						void onLogin({ username: username.trim(), password })
							.catch(() => undefined)
							.finally(() => {
								setPassword("");
								setRevealPassword(false);
							});
					}}
				>
					{/* 欢迎语保持单行，下方控件独立限宽并居中。 */}
					<header className="text-center">
						<h1 id="member-login-heading" className="mx-auto w-fit whitespace-nowrap text-4xl font-medium leading-snug">
							{t("heading")}
						</h1>
					</header>
					{error && (
						<ErrorState message={error} onRetry={pending ? undefined : () => void onRetry().catch(() => undefined)} />
					)}
					<fieldset disabled={pending} className="mx-auto w-full min-w-0 max-w-sm space-y-5">
						<legend className="sr-only">{t("legend")}</legend>
						{onLogin && (
							<>
								{/* label 视觉隐藏、语义保留：placeholder 承担可见提示，读屏与 e2e 仍按 label 定位。 */}
								<div>
									<label htmlFor="login-username" className="sr-only">
										{t("username")}
									</label>
									<input
										id="login-username"
										name="username"
										autoComplete="username"
										required
										maxLength={32}
										placeholder={t("usernamePlaceholder")}
										value={username}
										onChange={(event) => setUsername(event.target.value)}
										className={fieldClass}
									/>
								</div>
								<div className="relative">
									<label htmlFor="login-password" className="sr-only">
										{t("password")}
									</label>
									<input
										id="login-password"
										name="password"
										type={revealPassword ? "text" : "password"}
										autoComplete="current-password"
										required
										maxLength={128}
										placeholder={t("passwordPlaceholder")}
										value={password}
										onChange={(event) => setPassword(event.target.value)}
										className={`${fieldClass} pr-11`}
									/>
									<button
										type="button"
										aria-label={t(revealPassword ? "hidePassword" : "showPassword")}
										aria-pressed={revealPassword}
										onClick={() => setRevealPassword((value) => !value)}
										className="absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center rounded-r-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50"
									>
										<PasswordEyeIcon off={revealPassword} />
									</button>
								</div>
								<button type="submit" aria-busy={pending} className={primaryButtonClass}>
									{t(pending ? "processing" : onOidcLogin ? "passwordSubmit" : "submit")}
								</button>
							</>
						)}
						{onOidcLogin && (
							<button
								type="button"
								aria-busy={pending}
								className={
									onLogin ? `${buttonClass} border border-[var(--kit-border)] text-[var(--kit-fg)]` : primaryButtonClass
								}
								onClick={() => void onOidcLogin().catch(() => undefined)}
							>
								{t("oidcSubmit")}
							</button>
						)}
					</fieldset>
				</form>
			</div>
		</main>
	);
}
