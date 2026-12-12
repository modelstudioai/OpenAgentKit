import type { KitRuntimeConfig } from "@openagentkit/sdk/protocol";
import { KitLocaleProvider } from "@openagentpack/kit-chat-ui";
import { App as AntdApp, Button, ConfigProvider } from "antd";
import enUS from "antd/locale/en_US";
import zhCN from "antd/locale/zh_CN";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import styles from "./app.module.less";
import { AdminLogin } from "./features/auth/admin-login.tsx";
import { BrandingPage } from "./features/branding/branding-page.tsx";
import { MembersPage } from "./features/members/members-page.tsx";
import { ConsoleLayout } from "./features/navigation/console-layout.tsx";
import { type ConsoleTab, consoleRouteTab } from "./features/navigation/console-route.ts";
import { ConsoleRouter, useConsoleRoute } from "./features/navigation/console-router.tsx";
import { OperationsPage } from "./features/operations/operations-page.tsx";
import { CreateTemplatePage } from "./features/templates/create-template-page.tsx";
import { TemplateDebugCleanupNotice } from "./features/templates/template-debug-cleanup-notice.tsx";
import { TemplateExitConfirmationProvider } from "./features/templates/template-exit-confirmation.tsx";
import { TemplateListPage } from "./features/templates/template-list-page.tsx";
import { SessionUsagePage } from "./features/usage/session-usage-page.tsx";
import { logoutAdminOidc, startAdminOidc } from "./lib/admin-oidc.ts";
import { antdTheme } from "./lib/antd-theme.ts";
import { adminToken } from "./lib/api.ts";
import { getAdminSession, subscribeAdminSession, watchAdminActivity } from "./lib/kit.ts";

const PAGE_COMPONENTS = {
	usage: SessionUsagePage,
	branding: BrandingPage,
};

function renderSimplePage(tab: ConsoleTab, includesMigratedAudit: boolean) {
	if (tab === "operations") return <OperationsPage includesMigratedAudit={includesMigratedAudit} />;
	const Page = tab in PAGE_COMPONENTS ? PAGE_COMPONENTS[tab as keyof typeof PAGE_COMPONENTS] : null;
	return Page ? <Page /> : null;
}

interface AppProps {
	auth?: KitRuntimeConfig["auth"];
	login?: KitRuntimeConfig["login"];
	adminAuth?: KitRuntimeConfig["adminAuth"];
	loginError?: string;
}

export function App(props: AppProps) {
	const { i18n } = useTranslation();
	// antd / dayjs 内置文案跟随当前语言（业务自写中文的迁移在后续阶段）。
	const antdLocale = i18n.resolvedLanguage === "en" ? enUS : zhCN;
	useEffect(() => {
		const applyDayjs = (lng: string) => dayjs.locale(lng === "en" ? "en" : "zh-cn");
		applyDayjs(i18n.language);
		i18n.on("languageChanged", applyDayjs);
		return () => {
			i18n.off("languageChanged", applyDayjs);
		};
	}, [i18n]);
	// button/wave 对齐百炼 BailianConfigProvider：按钮无点击波纹、两字按钮不自动拆分
	return (
		<ConfigProvider theme={antdTheme} locale={antdLocale} button={{ autoInsertSpace: false }} wave={{ disabled: true }}>
			{/* chat-ui 词典与 antd 共用同一语言来源，保证三处文案一致（方案 §3.2）。 */}
			<KitLocaleProvider locale={i18n.resolvedLanguage === "en" ? "en" : "zh-CN"}>
				<AntdApp>
					<TemplateExitConfirmationProvider>
						<ConsoleRouter>
							<ConsoleApp {...props} />
						</ConsoleRouter>
					</TemplateExitConfirmationProvider>
				</AntdApp>
			</KitLocaleProvider>
		</ConfigProvider>
	);
}

function isRootTab(next: string, route: ReturnType<typeof useConsoleRoute>["route"]) {
	return next === route.page && !route.id && !route.tab && !route.preset;
}
function ConsoleApp({ auth, adminAuth, loginError, login }: AppProps) {
	const { t } = useTranslation(["common", "auth"]);
	const { message } = AntdApp.useApp();
	const { route, navigate, complete, locked: navigationLocked, setLocked: setNavigationLocked } = useConsoleRoute();
	const tab = consoleRouteTab(route);
	const cookie = Boolean(login ?? adminAuth);
	const [token, setToken] = useState(() => (cookie ? "" : adminToken()));
	const [savedTemplateName, setSavedTemplateName] = useState<string>();
	const session = useSyncExternalStore(subscribeAdminSession, getAdminSession);
	const sessionId = session?.session_id;
	useEffect(() => {
		if (sessionId) return watchAdminActivity();
	}, [sessionId]);
	const [loggingOut, setLoggingOut] = useState(false);
	if (cookie && !session)
		return (
			<AdminLogin
				password={login?.admin.passwordLogin ?? false}
				onSso={adminAuth ? () => startAdminOidc(adminAuth, auth?.oidc) : undefined}
				error={loginError}
			/>
		);
	if (!session && !token) return <AdminLogin onLogin={setToken} />;
	const interactiveAdmin = session?.role === "admin";
	const simplePage = renderSimplePage(tab, interactiveAdmin);
	return (
		<ConsoleLayout
			tab={tab}
			onChange={(next) => {
				if (isRootTab(next, route)) return;
				setSavedTemplateName(undefined);
				navigate({ page: next });
			}}
			disabled={navigationLocked}
			headerActions={
				cookie ? (
					<Button
						type="text"
						loading={loggingOut}
						onClick={async () => {
							setLoggingOut(true);
							try {
								await logoutAdminOidc();
							} catch {
								void message.error(t("auth:oidcLogoutFailed"));
							} finally {
								setLoggingOut(false);
							}
						}}
					>
						{t("auth:oidcLogout")}
					</Button>
				) : null
			}
		>
			<TemplateDebugCleanupNotice />
			{simplePage ??
				(tab === "template-create" ? (
					<CreateTemplatePage
						onPendingChange={setNavigationLocked}
						onCancel={() => navigate({ page: "template-list" })}
						onSaved={(template) => {
							setSavedTemplateName(template.name);
							complete({ page: "template-list" });
						}}
					/>
				) : tab === "template-list" ? (
					<TemplateListPage
						savedName={savedTemplateName}
						onPendingChange={setNavigationLocked}
						onCreate={() => {
							setSavedTemplateName(undefined);
							navigate({ page: "template-create" });
						}}
					/>
				) : (
					<MembersPage auth={auth} canMigrateLegacyOwnership={interactiveAdmin} onPendingChange={setNavigationLocked} />
				))}
			{tab !== "template-create" && tab !== "template-list" && route.page !== "member-groups" ? (
				<p className={styles.pageFootnote}>{t("footnote.agentAssets")}</p>
			) : null}
		</ConsoleLayout>
	);
}
