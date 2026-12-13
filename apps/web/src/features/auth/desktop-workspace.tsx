import type { MemberAuthController } from "@openagentkit/sdk/auth";
import type { useMemberAuth } from "@openagentkit/sdk/auth/hooks";
import { Activity, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { routeUrl } from "../../lib/use-route.ts";
import { requestDesktopLogin } from "./desktop-session.ts";
import { MemberLoginForm } from "./member-login-form.tsx";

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

export function DesktopWorkspace({
	auth,
	controller,
	host,
	error,
	children,
}: {
	auth: Auth;
	controller: MemberAuthController;
	host: Extract<NonNullable<Window["kitDesktop"]>, { role: "main" }>;
	error: string | null;
	children: (session: Workspace, logout: () => Promise<void>) => ReactNode;
}) {
	const { t } = useTranslation("auth");
	const [workspace, setWorkspace] = useState<Workspace | null>(null);
	const [handoff, setHandoff] = useState(false);
	const [ending, setEnding] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const inFlight = useRef(false);
	const signedIn = auth.status === "signed-in" || auth.status === "anonymous";
	const switched = !!(workspace && signedIn && workspace.member?.member_id !== auth.member?.member_id);
	const visible = signedIn && !handoff && !ending && !switched;

	useLayoutEffect(() => {
		if (visible && auth.client && auth.chatProvider)
			setWorkspace({ client: auth.client, chatProvider: auth.chatProvider, member: auth.member });
	}, [visible, auth.client, auth.chatProvider, auth.member]);

	const logout = useCallback(async () => {
		setEnding(true);
		setWorkspace(null);
		setNotice(null);
		window.history.replaceState(null, "", routeUrl({ view: "new" }));
		try {
			await controller.logout();
		} finally {
			setEnding(false);
		}
	}, [controller]);
	useEffect(() => {
		if (switched && !auth.pending && !handoff) void logout().catch(() => undefined);
	}, [switched, auth.pending, handoff, logout]);

	async function enterpriseLogin() {
		if (inFlight.current) return;
		inFlight.current = true;
		setHandoff(true);
		setNotice(null);
		try {
			if (!(await requestDesktopLogin(host, controller))) setNotice(t("desktopCancelled"));
		} catch {
			setNotice(t("desktopFailed"));
		} finally {
			inFlight.current = false;
			setHandoff(false);
		}
	}
	if (!workspace && auth.status === "checking") return null;
	const shown = visible ? auth : workspace;
	const form = (
		<MemberLoginForm
			desktop
			locked={!!workspace}
			pending={auth.pending || handoff || ending || switched}
			error={error ?? notice}
			onLogin={
				controller.passwordLogin
					? (input) => {
							setNotice(null);
							return controller.login(input);
						}
					: undefined
			}
			onOidcLogin={controller.mode === "oidc" ? enterpriseLogin : undefined}
			onRetry={auth.status === "error" ? auth.retry : undefined}
			onExit={workspace ? () => void logout().catch(() => undefined) : undefined}
		/>
	);
	return (
		<>
			{shown && <Activity mode={visible ? "visible" : "hidden"}>{children(shown, logout)}</Activity>}
			{!visible && (workspace ? <SessionLock>{form}</SessionLock> : form)}
		</>
	);
}
