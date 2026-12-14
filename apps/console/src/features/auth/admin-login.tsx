import {
	ErrorState,
	LoginFields,
	LoginLayout,
	loginButtonClass,
	loginCardClass,
	loginPrimaryButtonClass,
} from "@openagentpack/kit-chat-ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { setLocale } from "../../i18n/index.ts";
import { loginAdminPassword } from "../../lib/admin-oidc.ts";

type AdminLoginProps = { onSso?: () => Promise<void>; password?: boolean; error?: string };

export function AdminLogin(props: AdminLoginProps) {
	const { t, i18n } = useTranslation(["auth", "common"]);
	const isEn = i18n.resolvedLanguage === "en";
	const nextLabel = isEn ? t("common:languageSwitcher.zh") : t("common:languageSwitcher.en");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState(props.error);

	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const description = props.onSso ? (props.password ? "dualIntro" : "oidcIntro") : props.password ? "intro" : "noLogin";
	return (
		<LoginLayout
			t={(key) => t(key)}
			language={{
				label: nextLabel,
				ariaLabel: t("common:languageSwitcher.switchTo", { language: nextLabel }),
				onClick: () => void setLocale(isEn ? "zh-CN" : "en"),
			}}
		>
			<form
				className={loginCardClass}
				aria-labelledby="admin-login-heading"
				onSubmit={async (event) => {
					event.preventDefault();
					if (pending || !props.password) return;
					setError(undefined);
					setPending(true);
					try {
						await loginAdminPassword(username.trim(), password);
					} catch {
						setError(t("invalidPassword"));
					} finally {
						setPassword("");
						setPending(false);
					}
				}}
			>
				<header className="text-center">
					<p className="mb-3 text-[length:var(--kit-text-caption)] font-medium text-[var(--kit-fg-muted)]">
						Managed Agent
					</p>
					<h1 id="admin-login-heading" className="text-[length:var(--kit-text-display)] font-medium leading-snug">
						{t("heading")}
					</h1>
					<p role="status" className="mt-3 text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg-muted)]">
						{t(description)}
					</p>
				</header>
				{error && <ErrorState hideHeading message={error} />}
				<fieldset disabled={pending} className="mx-auto w-full min-w-0 max-w-sm space-y-5">
					<legend className="sr-only">{t("heading")}</legend>
					{props.password && (
						<LoginFields
							dual={!!props.onSso}
							t={(key) => t(key)}
							state={{ username, password, setUsername, setPassword, busy: pending }}
						/>
					)}
					{props.onSso && (
						<button
							type="button"
							aria-busy={pending}
							className={
								props.password
									? `${loginButtonClass} border border-[var(--kit-border)] text-[var(--kit-fg)]`
									: loginPrimaryButtonClass
							}
							onClick={async () => {
								setError(undefined);
								setPending(true);
								try {
									await props.onSso?.();
								} catch (cause) {
									setError(cause instanceof Error ? cause.message : t("oidcFailed"));
									setPending(false);
								}
							}}
						>
							{t("oidcLogin")}
						</button>
					)}
				</fieldset>
			</form>
		</LoginLayout>
	);
}
