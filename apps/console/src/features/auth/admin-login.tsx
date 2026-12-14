import {
	ErrorState,
	LoginFields,
	LoginLayout,
	loginButtonClass,
	loginCardClass,
	loginPrimaryButtonClass,
} from "@openagentpack/kit-chat-ui";
import { Button, Card, Input } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { setLocale } from "../../i18n/index.ts";
import { loginAdminPassword } from "../../lib/admin-oidc.ts";
import { setAdminToken } from "../../lib/auth.ts";
import { LanguageSwitcher } from "../navigation/language-switcher.tsx";
import styles from "./auth.module.less";

type AdminLoginProps =
	| { onLogin: (token: string) => void }
	| { onSso?: () => Promise<void>; password?: boolean; error?: string };

export function AdminLogin(props: AdminLoginProps) {
	const { t, i18n } = useTranslation(["auth", "common"]);
	const isEn = i18n.resolvedLanguage === "en";
	const nextLabel = isEn ? t("common:languageSwitcher.zh") : t("common:languageSwitcher.en");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("error" in props ? props.error : undefined);

	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	if ("onLogin" in props)
		return (
			<div className={styles.loginRoot}>
				<Card className={styles.loginCard}>
					<LanguageSwitcher />
					<h1>{t("heading")}</h1>
					<p className={styles.loginHint}>
						{t("hintPrefix")} <code>ADMIN_TOKEN</code>
						{t("hintSuffix")}
					</p>
					<form
						onSubmit={(event) => {
							event.preventDefault();
							const token = new FormData(event.currentTarget).get("token") as string;
							setAdminToken(token);
							props.onLogin(token);
						}}
					>
						<Input.Password name="token" required placeholder="ADMIN_TOKEN" className={styles.fieldGap} />
						<Button type="primary" htmlType="submit" block className={styles.fieldGap}>
							{t("submit")}
						</Button>
					</form>
				</Card>
			</div>
		);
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
					<h1 id="admin-login-heading" className="mx-auto w-fit text-4xl font-medium leading-snug">
						{t("heading")}
					</h1>
					{!props.password && !props.onSso && (
						<p role="status" className="mt-3 text-[length:var(--kit-text-label)] leading-6 text-[var(--kit-fg-muted)]">
							{t("noLogin")}
						</p>
					)}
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
									? loginButtonClass + " border border-[var(--kit-border)] text-[var(--kit-fg)]"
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
