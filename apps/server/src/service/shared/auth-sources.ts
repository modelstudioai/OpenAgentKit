import { Inject, Injectable } from "@nestjs/common";
import type { ServerConfig } from "../../config.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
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

// 每个 Server 独立注册，密码限流和远端密钥缓存只在本实例内共享。
@Injectable()
export class AuthSourceRegistry extends ProviderRegistry {
	get password() {
		return this.get(PasswordProvider)!;
	}
	get keycloak() {
		return this.get(KeycloakProvider);
	}
	constructor(
		@Inject(KIT_CONFIG) config: ServerConfig,
		@Inject(MemberDirectoryService) members: MemberDirectoryService,
	) {
		super();
		this.register(PasswordProvider, new PasswordProvider(config, members));
		if (config.oidc) this.register(KeycloakProvider, new KeycloakProvider(config.oidc));
	}
}
