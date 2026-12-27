import type { createCookieMemberAuthController, MemberAuthController } from "@openagentkit/sdk/auth";
import type { OidcClientConfig } from "@openagentkit/sdk/protocol";

interface Identity {
	memberId: string;
	sessionId: string;
}
type Provider = Pick<OidcClientConfig, "issuer" | "clientId" | "clientType" | "authorizationEndpoint"> & {
	id?: string;
};
type Pending = Parameters<CookieController["adoptOnboarding"]>[0];
type Receipt = { transaction: string; sourceId?: string } & (Identity | { onboarding: Pending });
interface DesktopBase {
	version: number;
	ready(version: number): Promise<number>;
}
type Main = DesktopBase & {
	role: "main";
	skydive?(session: string, request: import("../../lib/host").SkyCommand): Promise<unknown>;
	onSkydive?(callback: (message: import("../../lib/host").SkyEvent) => void): () => void;
	localTools?(request: unknown): Promise<unknown>;
	supportsAccountLink?: boolean;
	supportsLoginSources?: boolean;
	openLogin(provider?: Provider, linkSessionId?: string): Promise<Receipt | null>;
	confirm(transaction: string, identity: Identity | null): Promise<boolean>;
};
type Login = DesktopBase & {
	role: "login";
	provider?: Provider;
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
		automatic?: string;
		restore: CookieController["restoreCookieSession"];
		adopt: CookieController["adoptOnboarding"];
		link?: (id: string, sourceId?: string) => Promise<void>;
	}
>();

export function rememberProvider(
	controller: CookieController,
	config?: OidcClientConfig,
	link?: (id: string, sourceId?: string) => Promise<void>,
	automatic?: string,
) {
	if (config)
		providers.set(controller, {
			provider: { issuer: config.issuer, clientId: config.clientId },
			automatic,
			restore: controller.restoreCookieSession,
			adopt: controller.adoptOnboarding,
			link,
		});
}

// 仅消费首次恢复的结果。成功恢复后的过期、注销或组件重新挂载不重新弹窗。
export function takeAutomaticSource(controller: MemberAuthController) {
	const entry = providers.get(controller);
	if (!entry) return;
	const { status, pending, error } = controller.getSnapshot();
	if (status === "checking" || pending) return;
	const id = entry.automatic;
	entry.automatic = undefined;
	if (id && status === "signed-out" && !error && mayRestoreCookie()) return id;
}

export function validateDesktopProvider(
	expected: Provider | undefined,
	actual?: OidcClientConfig,
	selected?: Provider,
) {
	if (!expected) return;
	if (
		!actual ||
		expected.id !== selected?.id ||
		expected.issuer !== actual.issuer ||
		expected.authorizationEndpoint !== actual.authorizationEndpoint ||
		expected.clientId !== actual.clientId ||
		(expected.clientType ?? "public") !== (actual.clientType ?? "public")
	)
		throw new Error("员工登录来源已变更，请重新登录");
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

export function accountLinks(controller: MemberAuthController) {
	const { member, loginMethod } = controller.getSnapshot();
	const sources = controller.loginSources?.filter(
		(source) => !member?.oidc_sources?.some((bound) => bound.id === source.id),
	);
	const enabled =
		controller.mode === "oidc" &&
		controller.passwordLogin &&
		member?.has_password &&
		loginMethod !== "oidc" &&
		(member.oidc_sources ? !!sources?.length : member.oidc_bound === false);
	return { enabled, sources };
}

export async function linkEnterpriseAccount(controller: MemberAuthController, sourceId?: string) {
	const host = window.kitDesktop;
	const { pending } = controller.getSnapshot();
	const { enabled, sources } = accountLinks(controller);
	if (pending || !enabled || (sources && !sources.some((s) => s.id === sourceId)))
		throw new Error("当前无法关联企业账号");
	const original = await currentIdentity(controller);
	if (host?.role === "main" && host.supportsAccountLink) {
		await requestDesktopLogin(host, controller, original, sourceId);
		return;
	}
	const link = providers.get(controller)?.link;
	if (host || !link) throw new Error("请同步升级后关联企业账号");
	await link(original.sessionId, sourceId);
}

/** 不使用窗口焦点来判定登录完成。主窗口必须从共享 Cookie 独立恢复，确认后才可挂载工作区。 */
export async function requestDesktopLogin(
	host: Main,
	controller: MemberAuthController,
	original?: Identity,
	sourceId?: string,
) {
	const enterprise = providers.get(controller);
	if (!enterprise) throw new Error("当前站点未配置企业登录");
	const selection = controller.loginSources?.find((s) => s.id === sourceId);
	if (sourceId !== undefined && (!selection || !host.supportsLoginSources)) throw new Error("当前站点未启用该登录来源");
	const provider = selection
		? {
				id: selection.id,
				authorizationEndpoint: selection.authorizationEndpoint,
				issuer: selection.issuer,
				clientId: selection.clientId,
				clientType: selection.clientType,
			}
		: enterprise.provider;
	const receipt = await (original ? host.openLogin(provider, original.sessionId) : host.openLogin(provider));
	if (!receipt) return false;
	if (receipt.sourceId !== sourceId) {
		await host.confirm(receipt.transaction, null);
		throw new Error("登录窗口来源不符");
	}
	if ("onboarding" in receipt) {
		if (original) throw new Error("关联企业账号时不能创建成员");
		await enterprise.adopt({ ...receipt.onboarding, sourceId });
		return true;
	}
	try {
		await enterprise.restore(receipt.sessionId, async (view) => {
			if (view.member.member_id !== receipt.memberId) return false;
			if (
				original &&
				(receipt.memberId !== original.memberId ||
					receipt.sessionId === original.sessionId ||
					!view.member.oidc_bound ||
					(sourceId && !view.member.oidc_sources?.some((s) => s.id === sourceId)))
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
