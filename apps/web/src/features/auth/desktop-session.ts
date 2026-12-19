import type { createCookieMemberAuthController, MemberAuthController } from "@openagentkit/sdk/auth";
import type { OidcClientConfig } from "@openagentkit/sdk/protocol";

interface Identity {
	memberId: string;
	sessionId: string;
}
type Provider = Pick<OidcClientConfig, "issuer" | "clientId">;
type Pending = Parameters<CookieController["adoptOnboarding"]>[0];
type Receipt = { transaction: string } & (Identity | { onboarding: Pending });
interface DesktopBase {
	version: number;
	ready(version: number): Promise<number>;
}
type Main = DesktopBase & {
	role: "main";
	supportsAccountLink?: boolean;
	openLogin(provider?: Provider, linkSessionId?: string): Promise<Receipt | null>;
	confirm(transaction: string, identity: Identity | null): Promise<boolean>;
};
type Login = DesktopBase & {
	role: "login";
	provider?: OidcClientConfig;
	authorize?(state: string): boolean;
	linkSessionId?: string;
	onboarding?(pending: Pending): Promise<boolean>;
	complete(identity: Identity): Promise<boolean>;
};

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
	{
		provider: Provider;
		restore: CookieController["restoreCookieSession"];
		adopt: CookieController["adoptOnboarding"];
		link?: (id: string) => Promise<void>;
	}
>();

export function rememberProvider(
	controller: CookieController,
	config?: OidcClientConfig,
	link?: (id: string) => Promise<void>,
) {
	if (config)
		providers.set(controller, {
			provider: { issuer: config.issuer, clientId: config.clientId },
			restore: controller.restoreCookieSession,
			adopt: controller.adoptOnboarding,
			link,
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
	const { status, onboarding } = controller.getSnapshot();
	if (status === "onboarding") {
		if (!host.onboarding || host.linkSessionId || !onboarding?.state)
			throw new Error("无法移交首次登录，请同步升级桌面版与服务端");
		const { state, expires_at, previousSessionId } = onboarding;
		if (!(await host.onboarding({ state, expires_at, previousSessionId }))) throw new Error("登录窗口已过期");
		return;
	}
	if (!(await host.complete(await currentIdentity(controller)))) throw new Error("登录窗口已过期");
}

export async function linkEnterpriseAccount(controller: MemberAuthController) {
	const host = window.kitDesktop;
	const { member, pending } = controller.getSnapshot();
	if (pending || !controller.passwordLogin || !member?.has_password || member.oidc_bound !== false)
		throw new Error("当前无法关联企业账号");
	const original = await currentIdentity(controller);
	if (host?.role === "main" && host.supportsAccountLink) {
		await requestDesktopLogin(host, controller, original);
		return;
	}
	const link = providers.get(controller)?.link;
	if (host || !link) throw new Error("请同步升级后关联企业账号");
	await link(original.sessionId);
}

/** 不使用窗口焦点来判定登录完成。主窗口必须从共享 Cookie 独立恢复，确认后才可挂载工作区。 */
export async function requestDesktopLogin(host: Main, controller: MemberAuthController, original?: Identity) {
	const enterprise = providers.get(controller);
	if (!enterprise) throw new Error("当前站点未配置企业登录");
	const receipt = await (original
		? host.openLogin(enterprise.provider, original.sessionId)
		: host.openLogin(enterprise.provider));
	if (!receipt) return false;
	if ("onboarding" in receipt) {
		if (original) throw new Error("关联企业账号时不能创建成员");
		await enterprise.adopt(receipt.onboarding);
		return true;
	}
	try {
		await enterprise.restore(receipt.sessionId, async (view) => {
			if (view.member.member_id !== receipt.memberId) return false;
			if (
				original &&
				(receipt.memberId !== original.memberId || receipt.sessionId === original.sessionId || !view.member.oidc_bound)
			)
				return false;
			return host.confirm(receipt.transaction, { memberId: view.member.member_id, sessionId: view.session_id });
		});
	} catch (error) {
		await host.confirm(receipt.transaction, null);
		throw error;
	}
	return true;
}
