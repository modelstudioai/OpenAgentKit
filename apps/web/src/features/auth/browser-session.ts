import type { CookieMemberAuthOptions, MemberAuthController } from "@openagentkit/sdk/auth";
import type { MemberLoginRequest, OidcClientConfig } from "@openagentkit/sdk/protocol";

/** 仅在工作区退出中断后，由下一次主动登录先完成退出。失败时不提交新凭据、不打开企业窗口。 */
export function createLoginActions(controller: MemberAuthController) {
	let interrupted = false;
	async function logout() {
		try {
			await controller.logout();
			interrupted = false;
		} catch (error) {
			interrupted = controller.getSnapshot().status === "error";
			throw error;
		}
	}
	return {
		logout,
		async login(input: MemberLoginRequest) {
			if (interrupted) await logout();
			return controller.login(input);
		},
		async loginWithOidc(open = controller.loginWithOidc) {
			if (interrupted) await logout();
			return open();
		},
	};
}

/** Cookie 由服务端持有；标签页仅广播“重新读取 /me”，不广播账号或凭据。 */
export function createBrowserSessionEvents(
	baseUrl: string,
	oidc?: OidcClientConfig,
): NonNullable<CookieMemberAuthOptions["events"]> {
	try {
		window.sessionStorage.removeItem(`kit_member_session:${baseUrl}`);
		if (oidc)
			window.sessionStorage.removeItem(`kit:oidc:session:${JSON.stringify([baseUrl, oidc.issuer, oidc.clientId])}`);
	} catch {
		/* 禁止 Web Storage 时仍可通过 Cookie 恢复。 */
	}
	let channel: BroadcastChannel | undefined;
	const scope = `kit:session:${baseUrl}`;
	return {
		async serialize(action) {
			if (navigator.locks) await navigator.locks.request(scope, action);
			else await action();
		},
		subscribe({ activity, synchronize }) {
			const events = new AbortController();
			const listenerOptions = { signal: events.signal, passive: true };
			const foreground = () => {
				if (document.visibilityState === "visible") synchronize();
			};
			const interact = (event: Event) => {
				if (event.isTrusted && document.visibilityState === "visible") activity();
			};
			for (const name of ["pointerdown", "keydown", "wheel"]) window.addEventListener(name, interact, listenerOptions);
			// 桌面窗口由主进程协调交接，避免失焦、恢复焦点或广播抢在显式回读之前切换账号。
			if (window.kitDesktop) return () => events.abort();
			window.addEventListener("focus", foreground, listenerOptions);
			window.addEventListener("pageshow", foreground, listenerOptions);
			document.addEventListener("visibilitychange", foreground, listenerOptions);
			if (typeof BroadcastChannel !== "undefined") {
				try {
					channel = new BroadcastChannel(scope);
					channel.onmessage = synchronize;
				} catch {
					/* 存储分区禁止跨标签消息时，继续在前台恢复时检查会话。 */
				}
			}
			return () => {
				events.abort();
				channel?.close();
				channel = undefined;
			};
		},
		announce: () => channel?.postMessage("changed"),
	};
}
