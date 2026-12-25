export interface OidcGroups {
	admin?: string;
	user?: string;
	adminRedirectUri?: string;
}

export type OidcClient =
	| { clientType: "public"; groups?: OidcGroups }
	| {
			clientType: "confidential";
			clientSecret: string;
			redirectUris: string[];
			parEnabled: boolean;
			groups?: OidcGroups;
	  };

export type OidcConfig = OidcClient & {
	endpoints?: { authorization: string; token: string; jwks: string; userInfo?: string };
	issuer: string;
	clientId: string;
	audience: string;
	adminUsersUrl: string;
	adminApiUrl: string;
	legacyUnbindsReviewed: boolean;
	/** 仅由旧部署记录恢复，不从升级后的分组配置推断。 */
	legacyDualGroup?: boolean;
};

export interface VerifiedToken {
	sessionId?: string;
	subject: string;
	subjectKey: string;
	tokenKey: string;
	issuedAt: number;
	expiresAt: string;
	profile: { preferredUsername?: string; displayName?: string; email?: string };
	groups?: string[];
	ungrouped?: true;
}

export type LoginRole = "member" | "admin";
export interface EnterpriseProvider {
	readonly config: OidcConfig;
	readonly issuerKey: string;
	keyOf(value: string): string;
	verify(token?: string): Promise<VerifiedToken | null>;
	verifyIdToken(token: unknown, nonce: string, proof: VerifiedToken): Promise<VerifiedToken["profile"]>;
	readUserInfo(token: string, subject: string): Promise<VerifiedToken["profile"] | undefined>;
}
export interface LoginExtension {
	id: string;
	label: string;
	roles: LoginRole[];
	automatic?: LoginRole[];
	provider: EnterpriseProvider;
}
type Entry = { sources: string[]; legacy?: string; automatic?: string };
export interface RegisteredLogins {
	providers: { id: string; label: string; client: OidcConfig; provider?: EnterpriseProvider }[];
	member: Entry;
	admin: Entry;
}
