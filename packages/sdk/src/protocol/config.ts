import { z } from "zod";

const OidcClientConfigSchema = z.object({
	issuer: z.url(),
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

/** Kit Server 始终支持成员密码登录，企业登录按部署配置启用。 */
export const KitServerAuthConfigSchema = z.discriminatedUnion("mode", [
	z.object({ mode: z.literal("member"), passwordLogin: z.literal(true) }),
	OidcAuthConfigSchema.extend({ passwordLogin: z.literal(true) }),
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
		passwordLogin: z.literal(true),
		oidc: OidcClientConfigSchema.optional(),
	}),
]);

/** `GET /api/config` 的运行时公开配置。所有端启动必读，禁止假设同源。 */
export const KitRuntimeConfigSchema = z.object({
	apiBaseUrl: z.string(),
	protocolVersion: z.string(),
	gateway: z.enum(["sdk", "mock"]),
	/** 省略时体验页按 Kit 成员密码登录处理。 */
	auth: KitAuthConfigSchema.optional(),
	adminAuth: AdminAuthConfigSchema.optional(),
	capabilities: z.object({
		streaming: z.boolean(),
		fileUpload: z.boolean(),
		artifacts: z.boolean(),
		threads: z.boolean(),
		mcpApps: z.boolean().optional(),
	}),
	branding: z.object({
		productName: z.string(),
		logoUrl: z.string().optional(),
		accent: z.string().optional(),
	}),
});
export type KitRuntimeConfig = z.infer<typeof KitRuntimeConfigSchema>;

export const PROTOCOL_VERSION = "3.0.0";
export const PROTOCOL_VERSION_HEADER = "x-kit-protocol-version";

export function isProtocolCompatible(version: string): boolean {
	return /^3\./.test(version);
}
