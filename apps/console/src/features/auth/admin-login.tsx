import { Alert, Button, Card, Input } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { loginAdminPassword } from "../../lib/admin-oidc.ts";
import { setAdminToken } from "../../lib/auth.ts";
import { LanguageSwitcher } from "../navigation/language-switcher.tsx";
import styles from "./auth.module.less";

type AdminLoginProps =
	| { onLogin: (token: string) => void }
	| { onSso?: () => Promise<void>; password?: boolean; error?: string };

export function AdminLogin(props: AdminLoginProps) {
	const { t } = useTranslation("auth");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("error" in props ? props.error : undefined);
	return (
		<div className={styles.loginRoot}>
			<Card className={styles.loginCard}>
				<div className="mb-4 flex justify-end">
					<LanguageSwitcher />
				</div>
				<h1 className={styles.loginTitle}>{t("heading")}</h1>
				{!("onLogin" in props) ? (
					<>
						{error ? <Alert type="error" title={error} className={styles.fieldGap} /> : null}
						{!props.password && !props.onSso && <p className={styles.loginHint}>{t("noLogin")}</p>}
						{props.password && (
							<form
								onSubmit={async (event) => {
									event.preventDefault();
									if (pending) return;
									const fields = new FormData(event.currentTarget);
									setError(undefined);
									setPending(true);
									try {
										await loginAdminPassword(
											String(fields.get("username") ?? ""),
											String(fields.get("password") ?? ""),
										);
									} catch {
										setError(t("invalidPassword"));
									} finally {
										setPending(false);
									}
								}}
							>
								<Input
									name="username"
									autoComplete="username"
									required
									maxLength={32}
									aria-label={t("username")}
									placeholder={t("username")}
									className={styles.fieldGap}
								/>
								<Input.Password
									name="password"
									autoComplete="current-password"
									required
									maxLength={128}
									aria-label={t("password")}
									placeholder={t("password")}
									className={styles.fieldGap}
								/>
								<Button htmlType="submit" type="primary" block loading={pending} className={styles.fieldGap}>
									{t("passwordLogin")}
								</Button>
							</form>
						)}
						{props.onSso && (
							<Button
								type={props.password ? "default" : "primary"}
								block
								loading={pending}
								className={styles.fieldGap}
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
							</Button>
						)}
					</>
				) : (
					<>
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
					</>
				)}
			</Card>
		</div>
	);
}
