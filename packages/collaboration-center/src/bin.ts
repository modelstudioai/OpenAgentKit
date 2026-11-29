import { createRemoteJWKSet, jwtVerify } from "jose";
import { createAgentsApi, createCollaborationCenter, createOpenAiAgentsApi } from "./index.js";

function required(name: string) {
	const value = process.env[name]?.trim();
	if (!value) throw new Error(`Missing environment variable ${name}`);
	return value;
}

const issuer = required("COLLAB_OIDC_ISSUER");
const audience = required("COLLAB_OIDC_AUDIENCE");
const jwksUrl = new URL(required("COLLAB_OIDC_JWKS_URL"));
const baseUrl = new URL(required("COLLAB_AGENTS_BASE_URL"));
for (const url of [jwksUrl, baseUrl]) {
	if (
		url.protocol !== "https:" &&
		!(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
	) {
		throw new Error("OIDC and Agents API URLs must use HTTPS or loopback HTTP");
	}
}
const jwks = createRemoteJWKSet(jwksUrl);
const upstream =
	process.env.COLLAB_UPSTREAM ??
	(baseUrl.pathname.replace(/\/+$/, "").endsWith("/api/v1/agentstudio") ? "managed-agents" : "agents-api");
if (upstream !== "agents-api" && upstream !== "managed-agents") throw new Error("Invalid COLLAB_UPSTREAM");
const mcpName = upstream === "managed-agents" ? process.env.COLLAB_AGENTS_MCP_SERVER_NAME?.trim() : undefined;
const mcpSessionSecret = upstream === "managed-agents" ? process.env.COLLAB_MCP_SESSION_SECRET : undefined;
if (Boolean(mcpName) !== Boolean(mcpSessionSecret))
	throw new Error("Configure both MCP server name and session secret");
const center = await createCollaborationCenter({
	mcpSessionSecret,
	databaseUrl: required("COLLAB_DATABASE_URL"),
	agents:
		upstream === "agents-api"
			? createOpenAiAgentsApi({
					baseUrl: baseUrl.href,
					apiKey: required("COLLAB_AGENTS_API_KEY"),
					model: process.env.COLLAB_AGENTS_MODEL ?? "qwen3.8-max",
					instructions: process.env.COLLAB_AGENTS_INSTRUCTIONS,
				})
			: createAgentsApi({
					baseUrl: baseUrl.href,
					apiKey: required("COLLAB_AGENTS_API_KEY"),
					agentId: required("COLLAB_AGENTS_AGENT_ID"),
					environmentId: required("COLLAB_AGENTS_ENVIRONMENT_ID"),
					mcpServerName: mcpName,
					instructions: process.env.COLLAB_AGENTS_INSTRUCTIONS,
				}),
	origins: process.env.COLLAB_ALLOWED_ORIGINS?.split(",")
		.map((value) => value.trim())
		.filter(Boolean),
	async authenticateUser(token) {
		try {
			const { payload } = await jwtVerify(token, jwks, { issuer, audience, requiredClaims: ["sub", "exp"] });
			return payload.sub ? JSON.stringify([issuer, payload.sub]) : null;
		} catch {
			return null;
		}
	},
});

const server = center.listen({
	port: Number(process.env.COLLAB_PORT ?? "8790"),
	hostname: process.env.COLLAB_HOST ?? "127.0.0.1",
});
server.once("listening", () => process.stdout.write("Collaboration center listening\n"));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, () => {
		void center.close().catch(() => {
			process.exitCode = 1;
		});
	});
}
