import { type EnterpriseLogin, parseEnterprise } from "./navigation.ts";

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("无法确认员工登录配置");
	return value as Record<string, unknown>;
}

// 仅核对站点公开的员工能力。渲染进程提交的 issuer 不能作为导航信任依据。
export function approvedSource(data: unknown, input: unknown, site: string, dev: boolean): EnterpriseLogin {
	const requested = parseEnterprise(input, dev);
	const config = record(data);
	const auth = record(config.auth);
	const entry = config.login === undefined ? undefined : record(record(config.login).member);
	if (!requested || auth.mode !== "oidc" || (entry && entry.oidcLogin !== true)) throw new Error("站点未启用企业登录");
	const provider = parseEnterprise(auth.oidc, dev);
	if (
		!provider ||
		new URL(provider.issuer).origin === new URL(site).origin ||
		provider.issuer !== requested.issuer ||
		provider.clientId !== requested.clientId ||
		(requested.clientType && requested.clientType !== (provider.clientType ?? "public"))
	)
		throw new Error("企业登录配置不匹配");
	return provider;
}
export async function readSource(api: string, input: unknown, site: string, dev: boolean, signal: AbortSignal) {
	const response = await fetch(`${api}/api/config`, {
		signal,
		redirect: "error",
		credentials: "omit",
		cache: "no-store",
	});
	if (!response.ok) throw new Error("无法确认登录来源");
	return approvedSource(record(await response.json()).data, input, site, dev);
}
