import { Alert, Button, Card, Input } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { setAdminToken } from "../../lib/auth.ts";
import { LanguageSwitcher } from "../navigation/language-switcher.tsx";
import styles from "./auth.module.less";

type AdminLoginProps = { onLogin: (token: string) => void } | { onSso: () => Promise<void>; error?: string };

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
				{"onSso" in props ? (
					<>
						{error ? <Alert type="error" title={error} className={styles.fieldGap} /> : null}
						<Button
							type="primary"
							block
							loading={pending}
							className={styles.fieldGap}
							onClick={async () => {
								setError(undefined);
								setPending(true);
								try {
									await props.onSso();
								} catch (cause) {
									setError(cause instanceof Error ? cause.message : t("oidcFailed"));
									setPending(false);
								}
							}}
						>
							{t("oidcLogin")}
						</Button>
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
