import type { MemberAuthController } from "@openagentkit/sdk/auth";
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
	confirm(transaction: string, identity: Identity): Promise<boolean>;
};
type Login = DesktopBase & { role: "login"; complete(identity: Identity): Promise<boolean> };

declare global {
	interface Window {
		kitDesktop?: Main | Login;
	}
}
const providers = new WeakMap<MemberAuthController, Provider>();

export function rememberProvider(controller: MemberAuthController, config?: OidcClientConfig) {
	if (config) providers.set(controller, { issuer: config.issuer, clientId: config.clientId });
}

export async function readyDesktop() {
	const host = window.kitDesktop;
	if (host && (host.version !== 1 || (await host.ready(1)) !== 1)) throw new Error("桌面版与员工页面不兼容，请升级");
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
	const receipt = await host.openLogin(providers.get(controller));
	if (!receipt) return false;
	await controller.retry();
	const actual = await currentIdentity(controller);
	const verified = await host.confirm(receipt.transaction, actual);
	if (!verified || receipt.memberId !== actual.memberId || receipt.sessionId !== actual.sessionId)
		throw new Error("登录窗口与工作区身份不一致");
	return true;
}
