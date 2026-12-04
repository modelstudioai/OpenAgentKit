export const adminOidcPublicPaths: readonly string[] = [
	"/api/admin/auth/oidc/start",
	"/api/admin/auth/oidc/complete",
	"/api/admin/auth/oidc/cancel",
];

export const adminLogoutPath = "/api/admin/auth/logout";

export function isAdminLogout(path: string, method: string) {
	return path === adminLogoutPath && method.toUpperCase() === "POST";
}
