import { z } from "zod";

const OidcClientConfigSchema = z.object({
	issuer: z.url(),
	authorizationEndpoint: z.url({ protocol: /^https?$/ }).optional(),
	clientId: z.string().min(1),
	clientType: z.enum(["public", "confidential"]).optional(),
	adminUsersUrl: z.url({ protocol: /^https?$/ }).optional(),
});
export type OidcClientConfig = z.infer<typeof OidcClientConfigSchema>;

const OidcAuthConfigSchema = z.object({
	mode: z.literal("oidc"),
	passwordLogin: z.boolean(),
	oidc: OidcClientConfigSchema,
});

/** 密码入口独立于企业登录。关闭两者时仍可恢复尚未失效的 Cookie。 */
export const KitServerAuthConfigSchema = z.discriminatedUnion("mode", [
	z.object({ mode: z.literal("member"), passwordLogin: z.boolean() }),
	OidcAuthConfigSchema,
]);

export const AdminAuthConfigSchema = z.object({
	mode: z.literal("oidc"),
	redirectUri: z.url({ protocol: /^https?$/ }),
});
export type AdminAuthConfig = z.infer<typeof AdminAuthConfigSchema>;

/** 客户端也可读取先前部署返回的认证配置。 */
export const KitAuthConfigSchema = z.discriminatedUnion("mode", [
	OidcAuthConfigSchema,
	z.object({
		mode: z.enum(["member", "anonymous"]),
		passwordLogin: z.boolean(),
		oidc: OidcClientConfigSchema.optional(),
	}),
]);

const sourceId = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
const sourceSchema = OidcClientConfigSchema.omit({ adminUsersUrl: true }).extend({
	id: sourceId,
	label: z.string().min(1).max(64),
	redirectUri: z.url().optional(),
});
export type LoginSource = z.infer<typeof sourceSchema>;
const PlatformLoginSchema = z.object({
	passwordLogin: z.boolean(),
	oidcLogin: z.boolean(),
	sources: z.array(sourceSchema).max(16).optional(),
	automatic: sourceId.optional(),
	legacy: sourceId.optional(),
});
export const LoginCapabilitiesSchema = z.object({
	member: PlatformLoginSchema.extend({ registration: z.boolean().optional() }),
	admin: PlatformLoginSchema,
});
export type LoginCapabilities = z.infer<typeof LoginCapabilitiesSchema>;

/** `GET /api/config` 的运行时公开配置。所有端启动必读，禁止假设同源。 */
export const KitRuntimeConfigSchema = z.object({
	apiBaseUrl: z.string(),
	protocolVersion: z.string(),
	gateway: z.enum(["sdk", "mock"]),
	/** 省略时体验页按 Kit 成员密码登录处理。 */
	auth: KitAuthConfigSchema.optional(),
	adminAuth: AdminAuthConfigSchema.optional(),
	login: LoginCapabilitiesSchema.optional(),
	capabilities: z.object({
		streaming: z.boolean(),
		fileUpload: z.boolean(),
		artifacts: z.boolean(),
		threads: z.boolean(),
	}),
	branding: z.object({
		productName: z.string(),
		logoUrl: z.string().optional(),
		accent: z.string().optional(),
	}),
});
export type KitRuntimeConfig = z.infer<typeof KitRuntimeConfigSchema>;

/** 旧服务缺少 login 时不推断管理员密码入口，也不能用员工 OIDC 打开管理登录。 */
export function readLoginCapabilities(
	config: Pick<KitRuntimeConfig, "auth" | "adminAuth" | "login">,
): LoginCapabilities {
	const member = { passwordLogin: config.auth?.passwordLogin ?? true, oidcLogin: config.auth?.mode === "oidc" };
	const adminOidc = config.adminAuth !== undefined;
	if (config.login === undefined) return { member, admin: { passwordLogin: false, oidcLogin: adminOidc } };
	const login = LoginCapabilitiesSchema.parse(config.login);
	for (const [role, entry] of Object.entries(login)) {
		const ids = new Set(entry.sources?.map((s) => s.id));
		if (
			(entry.automatic && !ids.has(entry.automatic)) ||
			(entry.legacy && !ids.has(entry.legacy)) ||
			(entry.sources &&
				(ids.size !== entry.sources.length ||
					!!ids.size !== entry.oidcLogin ||
					!!ids.size !== !!entry.legacy ||
					entry.sources.some((s) => (role === "admin") !== !!s.redirectUri)))
		)
			throw new Error("登录来源配置不一致");
	}
	if (
		!config.auth ||
		login.member.passwordLogin !== member.passwordLogin ||
		login.member.oidcLogin !== member.oidcLogin ||
		login.admin.oidcLogin !== adminOidc ||
		(adminOidc && !member.oidcLogin && !login.admin.sources?.length)
	)
		throw new Error("登录配置不一致，请检查服务版本");
	return login;
}

export const PROTOCOL_VERSION = "3.0.0";
export const PROTOCOL_VERSION_HEADER = "x-kit-protocol-version";

export function isProtocolCompatible(version: string): boolean {
	return /^3\./.test(version);
}
