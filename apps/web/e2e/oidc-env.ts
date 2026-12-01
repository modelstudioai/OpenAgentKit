/** 密码登录和页面回归使用隔离的 Realm 地址，只有企业登录操作才会访问它。 */
export const oidcEnv = {
	KIT_OIDC_ISSUER: "http://127.0.0.1:18180/realms/e2e",
	KIT_OIDC_CLIENT_ID: "kit-web",
	KIT_OIDC_AUDIENCE: "kit-api",
};
