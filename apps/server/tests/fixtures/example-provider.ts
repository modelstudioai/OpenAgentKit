import { OidcProvider } from "../../src/app.ts";
export class ExampleProvider extends OidcProvider {
	constructor(issuer: string, base: string, secret: string) {
		super({
			issuer,
			clientId: "desktop",
			clientType: "confidential",
			clientSecret: secret,
			audience: "server",
			parEnabled: false,
			endpoints: { authorization: issuer + "/auth", token: issuer + "/token", jwks: issuer + "/certs" },
			groups: { user: "/staff", admin: "/owners", adminRedirectUri: base + "/admin/" },
			redirectUris: [base + "/"],
			adminUsersUrl: "",
			adminApiUrl: "",
			legacyUnbindsReviewed: false,
		});
	}
}
