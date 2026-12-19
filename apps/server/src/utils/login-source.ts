import { KitError } from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../config.ts";

type Role = "member" | "admin";
export function defaultSource(config: ServerConfig, role: Role) {
	const entries = config.loginSources;
	if (!entries) return config.oidc;
	return entries.providers.find((s) => s.id === entries[role].legacy)?.client;
}
export function selectSource(config: ServerConfig, role: Role, id?: string) {
	if (id === undefined) return defaultSource(config, role);
	const entries = config.loginSources;
	const source = entries?.providers.find((s) => s.id === id);
	if (!source || !entries?.[role].sources.includes(id)) throw new KitError("forbidden", "登录方式不可用");
	return source.client;
}
