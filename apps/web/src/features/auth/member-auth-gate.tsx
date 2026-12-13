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
import { finishLogin } from "./desktop-session.ts";
import { DesktopWorkspace, type Workspace } from "./desktop-workspace.tsx";
import { MemberLoginForm } from "./member-login-form.tsx";
import { OidcOnboardingDialog } from "./oidc-onboarding-dialog.tsx";

export interface MemberAccountProps {
	member: MemberView | null;
	onLogout: () => Promise<void>;
}

export interface MemberExperienceProps extends MemberAccountProps {
	chatProvider: ChatProvider;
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
	function renderWorkspace(session: Workspace, onLogout: () => Promise<void>, key?: number) {
		if (!session.client || !session.chatProvider) return <ErrorState message={t("missingProvider")} />;
		return (
			<KitProvider key={key} client={session.client}>
				{children({ member: session.member, onLogout, chatProvider: session.chatProvider })}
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
	if (host?.role === "login" && auth.status !== "onboarding")
		return (
			<EnterpriseResult controller={controller} host={host} signedIn={auth.status === "signed-in"} error={error} />
		);
	if (auth.status === "signed-in" || auth.status === "anonymous")
		return renderWorkspace(auth, actions.logout, auth.generation);
	if (auth.status === "onboarding") {
		return (
			<OidcOnboardingDialog
				pending={auth.pending}
				error={error}
				onRetry={!auth.errorDetail || auth.errorDetail.retryable ? auth.retry : undefined}
				onComplete={controller.completeOidcOnboarding}
				onLogout={auth.logout}
			/>
		);
	}
	return (
		<MemberLoginForm
			pending={auth.pending}
			error={loginError}
			onLogin={controller.passwordLogin ? actions.login : undefined}
			onOidcLogin={controller.mode === "oidc" ? actions.loginWithOidc : undefined}
		/>
	);
}

function EnterpriseResult({
	controller,
	host,
	signedIn,
	error,
}: {
	controller: MemberAuthController;
	host: Extract<NonNullable<Window["kitDesktop"]>, { role: "login" }>;
	signedIn: boolean;
	error: string | null;
}) {
	const { t } = useTranslation("auth");
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (signedIn) void finishLogin(host, controller).catch(() => setFailed(true));
	}, [signedIn, host, controller]);
	return (
		<main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6">
			<p role="status">{error ?? t(failed || !signedIn ? "desktopFailed" : "restoring")}</p>
			{(failed || !signedIn) && (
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
