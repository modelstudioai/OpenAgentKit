import { Inject, Injectable } from "@nestjs/common";
import type { ServerConfig } from "../../config.ts";
import { KIT_CONFIG } from "../../utils/injection-tokens.ts";
import { KeycloakProvider } from "./keycloak-provider.ts";
import { MemberDirectoryService } from "./member-directory.ts";
import { PasswordProvider } from "./password-provider.ts";

// 每个 Server 独立注册，密码限流和远端密钥缓存只在本实例内共享。
@Injectable()
export class AuthSourceRegistry {
	readonly password: PasswordProvider;
	readonly keycloak?: KeycloakProvider;
	constructor(
		@Inject(KIT_CONFIG) config: ServerConfig,
		@Inject(MemberDirectoryService) members: MemberDirectoryService,
	) {
		this.password = new PasswordProvider(config, members);
		if (config.oidc) this.keycloak = new KeycloakProvider(config.oidc);
	}
}
