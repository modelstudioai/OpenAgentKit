import { AsyncLocalStorage } from "node:async_hooks";
import { Inject, Injectable } from "@nestjs/common";
import type { ServerConfig } from "../../config.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { selectSource } from "../../utils/login-source.ts";
import { KeycloakProvider } from "./keycloak-provider.ts";
import { MemberDirectoryService } from "./member-directory.ts";
import { PasswordProvider } from "./password-provider.ts";

/** 显式注册的构造器就是查找键，扩展不占用已有协议名或数据库枚举。 */
type ProviderKey<T extends object> = abstract new (...args: never[]) => T;

export class ProviderRegistry {
	private readonly providers = new Map<ProviderKey<object>, object>();

	register<T extends object>(key: ProviderKey<T>, provider: NoInfer<T>): void {
		if (this.providers.has(key)) throw new Error("认证提供方已注册");
		if (!(provider instanceof key)) throw new Error("认证提供方类型不匹配");
		this.providers.set(key, provider);
	}

	get<T extends object>(key: ProviderKey<T>): T | undefined {
		return this.providers.get(key) as T | undefined;
	}
}

import type { EnterpriseProvider, LoginExtension, LoginRole, RegisteredLogins } from "../../login-types.ts";

export type { EnterpriseProvider, LoginExtension } from "../../login-types.ts";

function endpoint(value: string) {
	const url = new URL(value);
	if (
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.href !== value ||
		!(
			url.protocol === "https:" ||
			(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
		)
	)
		throw new Error("无效的登录地址");
	return url;
}
function checkClient({ provider: { config: c }, roles }: LoginExtension) {
	if (
		c.clientType !== "confidential" ||
		!c.endpoints ||
		!c.clientSecret ||
		!c.clientId ||
		!c.audience ||
		c.parEnabled ||
		c.legacyDualGroup
	)
		throw new Error("扩展需要独立的机密客户端");
	const issuer = endpoint(c.issuer);

	if (!c.endpoints.authorization || !c.endpoints.token || !c.endpoints.jwks) throw new Error("缺少认证端点");
	for (const url of Object.values(c.endpoints))
		if (endpoint(url).origin !== issuer.origin) throw new Error("登录端点必须与签发方同源");
	for (const url of c.redirectUris) endpoint(url);
	if (roles.includes("member") && !c.redirectUris.length) throw new Error("缺少员工回调");
	if (roles.includes("admin")) {
		if (!c.groups?.admin || !c.groups.adminRedirectUri || c.redirectUris.includes(c.groups.adminRedirectUri))
			throw new Error("缺少管理组或独立回调");
		endpoint(c.groups.adminRedirectUri);
	}
}
function validateExtension(ext: LoginExtension, entries: RegisteredLogins, config: ServerConfig) {
	const { id, label, roles, provider } = ext;
	checkClient(ext);
	const groups = provider.config.groups;
	if (groups?.admin && groups.admin === groups.user) throw new Error("员工组和管理组必须不同");
	if (
		!/^[a-z][a-z0-9_-]{0,47}$/.test(id) ||
		["password", "keycloak"].includes(id) ||
		!label.trim() ||
		label.length > 64 ||
		!roles.length ||
		entries.providers.length >= 16
	)
		throw new Error("无效的登录扩展");
	if (entries.providers.some((p) => p.id === id || p.client.issuer === provider.config.issuer || p.label === label))
		throw new Error("登录来源重复");
	if (roles.includes("admin") && config.oidc?.legacyDualGroup) throw new Error("禁止绕过历史双组策略");

	if (ext.automatic?.some((role) => !roles.includes(role))) throw new Error("自动入口未启用");
}
export function registerLogins(config: ServerConfig, extensions: readonly LoginExtension[]): ServerConfig {
	if (!extensions.length) return config;
	const entries: RegisteredLogins = { providers: [], member: { sources: [] }, admin: { sources: [] } };
	const add = (role: LoginRole, id: string, automatic = false) => {
		if (role !== "member" && role !== "admin") throw new Error("未知登录入口");
		const entry = entries[role];
		if (!entry || entry.sources.includes(id) || (automatic && entry.automatic)) throw new Error("登录入口重复或无效");
		entry.sources.push(id);
		entry.legacy ??= id;
		if (automatic) entry.automatic = id;
	};
	if (config.oidc) {
		entries.providers.push({ id: "keycloak", label: "Keycloak", client: config.oidc });
		add("member", "keycloak");
		if (config.oidc.groups?.adminRedirectUri) add("admin", "keycloak");
	}
	for (const ext of extensions) {
		const { id, label, provider, roles, automatic } = ext;
		validateExtension(ext, entries, config);
		entries.providers.push({ id, label, client: provider.config, provider });
		for (const role of roles) add(role, id, automatic?.includes(role));
	}
	const adminCallbacks = new Set(
		entries.providers.filter((p) => entries.admin.sources.includes(p.id)).map((p) => p.client.groups?.adminRedirectUri),
	);
	for (const { client, id } of entries.providers) {
		if (
			client.clientType === "confidential" &&
			entries.member.sources.includes(id) &&
			client.redirectUris.some((uri) => adminCallbacks.has(uri))
		)
			throw new Error("回调不可跨端共用");
	}
	const oidc = entries.providers.find((p) => p.id === entries.member.legacy)?.client;
	return { ...config, oidc, authMode: oidc ? "oidc" : "member", loginSources: entries };
}
// 每个 Server 独立注册，密码限流和远端密钥缓存只在本实例内共享。
@Injectable()
export class AuthSourceRegistry extends ProviderRegistry {
	get password() {
		return this.get(PasswordProvider)!;
	}
	private readonly selected = new AsyncLocalStorage<{ provider?: EnterpriseProvider }>();
	get enterprise() {
		const scope = this.selected.getStore();
		return scope ? scope.provider : this.resolveProvider("member");
	}
	private resolveProvider(role: LoginRole, id?: string) {
		const client = selectSource(this.config, role, id);
		if (!client) return;
		const extension = this.config.loginSources?.providers.find((p) => p.client === client)?.provider;
		return extension ? this.get(extension.constructor as ProviderKey<EnterpriseProvider>) : this.get(KeycloakProvider);
	}
	run<T>(role: LoginRole, id: string | undefined, work: () => T) {
		return this.selected.run({ provider: this.resolveProvider(role, id) }, work);
	}
	constructor(
		@Inject(KIT_CONFIG) private readonly config: ServerConfig,
		@Inject(MemberDirectoryService) members: MemberDirectoryService,
	) {
		super();
		this.register(PasswordProvider, new PasswordProvider(config, members));
		for (const entry of config.loginSources?.providers ?? []) {
			const p = entry.provider;
			if (p) this.register(p.constructor as ProviderKey<EnterpriseProvider>, p);
		}
		if (config.oidc && !config.oidc.endpoints) this.register(KeycloakProvider, new KeycloakProvider(config.oidc));
	}
}
