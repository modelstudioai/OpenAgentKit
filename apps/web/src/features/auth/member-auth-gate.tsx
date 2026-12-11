import type { MemberAuthController } from "@openagentkit/sdk/auth";
import { useMemberAuth } from "@openagentkit/sdk/auth/hooks";
import type { MemberView } from "@openagentkit/sdk/protocol";
import type { ChatProvider } from "@openagentkit/sdk/providers";
import { KitProvider } from "@openagentkit/sdk/providers/kit/react";
import { ErrorState } from "@openagentpack/kit-chat-ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { resolveServerErrorMessage } from "../../i18n/server-error.ts";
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
	// 恢复登录期间不渲染任何 landing：刷新时整页留空，由恢复完成后的首个状态直接接管。
	if (auth.status === "checking") return null;
	if (auth.client && (auth.status === "signed-in" || auth.status === "anonymous")) {
		if (!auth.chatProvider) return <ErrorState message={t("missingProvider")} />;
		return (
			<KitProvider key={auth.generation} client={auth.client}>
				{children({ member: auth.member, onLogout: auth.logout, chatProvider: auth.chatProvider })}
			</KitProvider>
		);
	}
	const error = auth.errorDetail ? (resolveServerErrorMessage(auth.errorDetail) ?? auth.error) : auth.error;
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
			error={error}
			onLogin={controller.passwordLogin ? auth.login : undefined}
			onOidcLogin={controller.mode === "oidc" ? controller.loginWithOidc : undefined}
			onRetry={auth.retry}
		/>
	);
}
