import type { createCookieMemberAuthController, MemberAuthController } from "@openagentkit/sdk/auth";
import type { OidcClientConfig } from "@openagentkit/sdk/protocol";

interface Identity {
	memberId: string;
	sessionId: string;
}
type Provider = Pick<OidcClientConfig, "issuer" | "clientId">;
interface DesktopBase {
	version: number;
	ready(version: number): Promise<number>;
}
type Main = DesktopBase & {
	role: "main";
	openLogin(provider?: Provider): Promise<(Identity & { transaction: string }) | null>;
	confirm(transaction: string, identity: Identity | null): Promise<boolean>;
};
type Login = DesktopBase & { role: "login"; complete(identity: Identity): Promise<boolean> };

declare global {
	interface Window {
		kitDesktop?: Main | Login;
	}
}
type CookieController = ReturnType<typeof createCookieMemberAuthController>;
// Electron 以站点隔离持久分区。只记录是否中断，绝不缓存身份或凭据。
const pendingKey = "kit:desktop:login-pending";

export function mayRestoreCookie() {
	if (!window.kitDesktop) return true;
	if (window.kitDesktop.role !== "main") return false;
	try {
		return window.localStorage.getItem(pendingKey) === null;
	} catch {
		return false;
	}
}

export function markDesktopLoginPending(pending: boolean) {
	try {
		if (pending) window.localStorage.setItem(pendingKey, "1");
		else window.localStorage.removeItem(pendingKey);
		return true;
	} catch {
		// 存储不可用时禁止开始新的跨窗交接，但不得阻止退出。
		return false;
	}
}

const providers = new WeakMap<
	MemberAuthController,
	{ provider: Provider; restore: CookieController["restoreCookieSession"] }
>();

export function rememberProvider(controller: CookieController, config?: OidcClientConfig) {
	if (config)
		providers.set(controller, {
			provider: { issuer: config.issuer, clientId: config.clientId },
			restore: controller.restoreCookieSession,
		});
}

export async function readyDesktop() {
	const host = window.kitDesktop;
	if (host && (host.version !== 2 || (await host.ready(2)) !== 2)) throw new Error("桌面版与员工页面不兼容，请升级");
}

async function currentIdentity(controller: MemberAuthController) {
	const state = controller.getSnapshot();
	if (state.status !== "signed-in" || !state.client || !state.member) throw new Error("会话没有恢复");
	const view = await state.client.auth.me();
	if (
		!view.session_id ||
		view.member?.member_id !== state.member.member_id ||
		controller.getSnapshot().client !== state.client
	)
		throw new Error("账号或会话已经变更");
	return { memberId: view.member.member_id, sessionId: view.session_id };
}

export async function finishLogin(host: Login, controller: MemberAuthController) {
	if (!(await host.complete(await currentIdentity(controller)))) throw new Error("登录窗口已过期");
}

/** 不使用窗口焦点来判定登录完成。主窗口必须从共享 Cookie 独立恢复，确认后才可挂载工作区。 */
export async function requestDesktopLogin(host: Main, controller: MemberAuthController) {
	const enterprise = providers.get(controller);
	if (!enterprise) throw new Error("当前站点未配置企业登录");
	const receipt = await host.openLogin(enterprise.provider);
	if (!receipt) return false;
	try {
		await enterprise.restore(receipt.sessionId, async (view) => {
			if (view.member.member_id !== receipt.memberId) return false;
			return host.confirm(receipt.transaction, { memberId: view.member.member_id, sessionId: view.session_id });
		});
	} catch (error) {
		await host.confirm(receipt.transaction, null);
		throw error;
	}
	return true;
}
