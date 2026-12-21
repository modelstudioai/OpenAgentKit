import type { MemberAuthController } from "@openagentkit/sdk/auth";
import type { useMemberAuth } from "@openagentkit/sdk/auth/hooks";
import { Activity, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveServerErrorMessage } from "../../i18n/server-error.ts";
import { routeUrl } from "../../lib/use-route.ts";
import type { createLoginActions } from "./browser-session.ts";
import { watchDesktopSession } from "./desktop-foreground.ts";
import { markDesktopLoginPending, requestDesktopLogin, takeAutomaticSource } from "./desktop-session.ts";
import { type LoginFailure, MemberLoginForm } from "./member-login-form.tsx";
import { OidcOnboardingDialog } from "./oidc-onboarding-dialog.tsx";

type Auth = ReturnType<typeof useMemberAuth>;
export type Workspace = Pick<Auth, "member" | "chatProvider" | "client">;

/** 原生模态同时遮住 Portal；Activity 暂停工作区副作用并保留本地界面状态。 */
function SessionLock({ children }: { children: ReactNode }) {
	const dialog = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const node = dialog.current;
		node?.showModal();
		return () => node?.close();
	}, []);
	return (
		<dialog
			ref={dialog}
			aria-labelledby="member-login-heading"
			onCancel={(event) => event.preventDefault()}
			className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-auto bg-[var(--kit-bg)] text-[var(--kit-fg)] backdrop:bg-[var(--kit-surface)]"
		>
			{children}
		</dialog>
	);
}

function workspaceState(auth: Auth, workspace: Workspace | null, blocked: boolean) {
	const signedIn = auth.status === "signed-in" || auth.status === "anonymous";
	const switched = !!(workspace && signedIn && workspace.member?.member_id !== auth.member?.member_id);
	return { switched, visible: signedIn && !blocked && !switched };
}

export function DesktopWorkspace({
	auth,
	actions,
	controller,
	host,
	error,
	children,
}: {
	auth: Auth;
	actions: ReturnType<typeof createLoginActions>;
	controller: MemberAuthController;
	host: Extract<NonNullable<Window["kitDesktop"]>, { role: "main" }>;
	error: LoginFailure;
	children: (session: Workspace, logout: () => Promise<void>) => ReactNode;
}) {
	const { t } = useTranslation("auth");
	const [workspace, setWorkspace] = useState<Workspace | null>(null);
	const [handoff, setHandoff] = useState(false);
	const [ending, setEnding] = useState(false);
	const [notice, setNotice] = useState<"desktopCancelled" | "desktopFailed" | null>(null);
	const inFlight = useRef(false);
	const { switched, visible } = workspaceState(auth, workspace, handoff || ending);

	useEffect(() => {
		if (visible && auth.status === "signed-in" && !auth.pending) return watchDesktopSession(controller);
	}, [controller, visible, auth.status, auth.pending]);

	useLayoutEffect(() => {
		if (visible && auth.client && auth.chatProvider) {
			if (auth.member) markDesktopLoginPending(false);
			setWorkspace({ client: auth.client, chatProvider: auth.chatProvider, member: auth.member });
		}
	}, [visible, auth.client, auth.chatProvider, auth.member]);

	const logout = useCallback(async () => {
		// 即使退出请求断网或用户立即关窗，也不能重新打开上一位成员的工作区。
		markDesktopLoginPending(true);
		setEnding(true);
		setWorkspace(null);
		setNotice(null);
		window.history.replaceState(null, "", routeUrl({ view: "new" }));
		try {
			await actions.logout();
		} finally {
			setEnding(false);
		}
	}, [actions]);
	useEffect(() => {
		if (switched && !auth.pending && !handoff) void logout().catch(() => undefined);
	}, [switched, auth.pending, handoff, logout]);

	const enterpriseLogin = useCallback(
		async (sourceId?: string) => {
			if (inFlight.current || controller.getSnapshot().pending) return;
			inFlight.current = true;
			setHandoff(true);
			setNotice(null);
			try {
				if (!markDesktopLoginPending(true)) throw new Error("无法记录桌面登录状态");
				if (!(await requestDesktopLogin(host, controller, undefined, sourceId))) setNotice("desktopCancelled");
			} catch {
				setNotice("desktopFailed");
			} finally {
				inFlight.current = false;
				setHandoff(false);
			}
		},
		[host, controller],
	);
	useEffect(() => {
		if (auth.status === "checking" || auth.pending) return;
		const automatic = takeAutomaticSource(controller);
		if (automatic && !ending && !workspace) void enterpriseLogin(automatic);
	}, [auth.status, auth.pending, controller, enterpriseLogin, ending, workspace]);
	if (!workspace && auth.status === "checking") return null;
	const shown = visible ? auth : workspace;
	const form = (
		<MemberLoginForm
			locked={!!workspace}
			pending={auth.pending || auth.status === "checking" || handoff || ending || switched}
			error={notice ? t(notice) : error}
			onRegister={controller.register}
			onLogin={
				controller.passwordLogin
					? (input) => {
							setNotice(null);
							return actions.login(input);
						}
					: undefined
			}
			sources={controller.loginSources}
			onOidcLogin={
				controller.mode === "oidc" ? (sourceId) => actions.loginWithOidc(() => enterpriseLogin(sourceId)) : undefined
			}
			onExit={workspace ? () => void logout().catch(() => undefined) : undefined}
		/>
	);
	const login = workspace ? <SessionLock>{form}</SessionLock> : form;
	return (
		<>
			{shown && <Activity mode={visible ? "visible" : "hidden"}>{children(shown, logout)}</Activity>}
			{auth.status === "onboarding" ? (
				<OidcOnboardingDialog
					pending={auth.pending}
					error={resolveServerErrorMessage(auth.errorDetail) ?? auth.error}
					onComplete={controller.completeOidcOnboarding}
					onLogout={auth.logout}
				/>
			) : (
				!visible && login
			)}
		</>
	);
}
