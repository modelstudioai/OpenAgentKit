import type { MemberAuthController } from "@openagentkit/sdk/auth";
import { useMemberAuth } from "@openagentkit/sdk/auth/hooks";
import type { MemberView } from "@openagentkit/sdk/protocol";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import { KitProvider } from "@openagentkit/sdk/providers/kit/react";
import { ErrorState } from "@openagentpack/kit-chat-ui";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveServerErrorMessage } from "../../i18n/server-error.ts";
import { InvalidMemberCredentials } from "../../lib/backend.ts";
import { createLoginActions } from "./browser-session.ts";
import { finishLogin, linkEnterpriseAccount } from "./desktop-session.ts";
import { DesktopWorkspace, type Workspace } from "./desktop-workspace.tsx";
import { MemberLoginForm } from "./member-login-form.tsx";
import { OidcOnboardingDialog } from "./oidc-onboarding-dialog.tsx";

export interface MemberAccountProps {
	member: MemberView | null;
	onLogout: () => Promise<void>;
	onSecurity?: () => void;
}

export interface MemberExperienceProps extends MemberAccountProps {
	chatProvider: ChatProvider;
}

function securityCapabilities(controller: MemberAuthController, member: MemberView | null) {
	const link = controller.mode === "oidc" && member?.has_password && member.oidc_bound === false;
	const available =
		member &&
		controller.passwordLogin &&
		(member.has_password || (member.has_password === false && member.oidc_bound)) &&
		(controller.updatePassword || link);
	return { available, link };
}

/** 身份改变时整棵业务视图重新挂载；旧会话、草稿、附件与用量不进入新身份。 */
export function MemberAuthGate({
	controller,
	children,
}: {
	controller: MemberAuthController;
	children: (account: MemberExperienceProps) => ReactNode;
}) {
	const { t } = useTranslation("auth");
	const auth = useMemberAuth(controller);
	const actions = useMemo(() => createLoginActions(controller), [controller]);
	const host = typeof window !== "undefined" ? window.kitDesktop : undefined;
	const error = resolveServerErrorMessage(auth.errorDetail) ?? auth.error;
	const loginError = auth.errorDetail instanceof InvalidMemberCredentials ? auth.errorDetail : error;
	const [security, setSecurity] = useState(false);
	const [dismissed, setDismissed] = useState<string | null>(null);
	useEffect(() => {
		if (!error) setDismissed(null);
		if (auth.status !== "signed-in") setSecurity(false);
	}, [auth.status, error]);
	function renderNotice(notice: string | null) {
		if (auth.status !== "signed-in" || !notice) return null;
		return (
			<div className="fixed inset-x-4 top-4 z-50 mx-auto flex max-w-md items-center gap-2 rounded-[var(--kit-radius)] bg-[var(--kit-surface)] p-3 shadow-[var(--kit-shadow)]">
				<ErrorState message={notice} />
				<button type="button" className="min-h-11 shrink-0 px-2" onClick={() => setDismissed(notice)}>
					{t("onboarding.close")}
				</button>
			</div>
		);
	}
	const linkSources = controller.loginSources;
	function renderWorkspace(session: Workspace, onLogout: () => Promise<void>, key?: number) {
		if (!session.client || !session.chatProvider) return <ErrorState message={t("missingProvider")} />;
		const member = session.member;
		const { available, link } = securityCapabilities(controller, member);
		const onSecurity = auth.status === "signed-in" && available ? () => setSecurity(true) : undefined;
		const notice = error !== dismissed ? error : null;
		return (
			<KitProvider key={key} client={session.client}>
				{children({ member, onLogout, onSecurity, chatProvider: session.chatProvider })}
				{security && member && onSecurity ? (
					<OidcOnboardingDialog
						member={member}
						pending={auth.pending}
						error={notice}
						onComplete={controller.completeOidcOnboarding}
						onUpdate={controller.updatePassword}
						linkSources={linkSources}
						onLink={
							link
								? async (sourceId) => {
										await linkEnterpriseAccount(controller, sourceId);
									}
								: undefined
						}
						onLogout={async () => {
							const latest = controller.getSnapshot();
							setDismissed(resolveServerErrorMessage(latest.errorDetail) ?? latest.error);
							setSecurity(false);
						}}
					/>
				) : (
					renderNotice(notice)
				)}
			</KitProvider>
		);
	}
	if (host?.role === "main")
		return (
			<DesktopWorkspace controller={controller} auth={auth} actions={actions} host={host} error={loginError}>
				{renderWorkspace}
			</DesktopWorkspace>
		);
	// 恢复登录期间不渲染任何 landing：刷新时整页留空，由恢复完成后的首个状态直接接管。
	if (auth.status === "checking") return null;
	if (host?.role === "login")
		return (
			<EnterpriseResult
				controller={controller}
				host={host}
				readyToTransfer={auth.status === "signed-in" || auth.status === "onboarding"}
				error={error}
			/>
		);
	if (auth.status === "signed-in" || auth.status === "anonymous")
		return renderWorkspace(auth, actions.logout, auth.generation);
	if (auth.status === "onboarding") {
		return (
			<OidcOnboardingDialog
				pending={auth.pending}
				error={error}
				onComplete={controller.completeOidcOnboarding}
				onLogout={auth.logout}
			/>
		);
	}
	return (
		<MemberLoginForm
			pending={auth.pending}
			error={loginError}
			onRegister={controller.register}
			onLogin={controller.passwordLogin ? actions.login : undefined}
			sources={controller.loginSources}
			onOidcLogin={
				controller.mode === "oidc"
					? (id) =>
							actions.loginWithOidc(
								id && controller.loginWithSource ? () => controller.loginWithSource!(id) : undefined,
							)
					: undefined
			}
		/>
	);
}

function EnterpriseResult({
	controller,
	host,
	readyToTransfer,
	error,
}: {
	controller: MemberAuthController;
	host: Extract<NonNullable<Window["kitDesktop"]>, { role: "login" }>;
	readyToTransfer: boolean;
	error: string | null;
}) {
	const { t } = useTranslation("auth");
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (readyToTransfer) void finishLogin(host, controller).catch(() => setFailed(true));
	}, [readyToTransfer, host, controller]);
	return (
		<main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6">
			<p role="status">{error ?? t(failed || !readyToTransfer ? "desktopFailed" : "restoring")}</p>
			{(failed || !readyToTransfer) && (
				<button
					type="button"
					className="min-h-11 rounded-[var(--kit-radius-sm)] bg-[var(--kit-accent)] px-5 text-[var(--kit-accent-fg)]"
					onClick={() => window.close()}
				>
					{t("desktopReturn")}
				</button>
			)}
		</main>
	);
}
