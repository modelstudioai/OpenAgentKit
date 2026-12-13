import {
	KitError,
	McpAppResourceSchema,
	McpAppToolResultSchema,
	PROTOCOL_VERSION,
	PROTOCOL_VERSION_HEADER,
} from "@openagentkit/sdk/protocol";
import { type ClientOperations, createKitClient, type KitClient } from "@openagentkit/sdk/providers/kit";
import type { RequestClient } from "@openagentkit/sdk/request";

/** 旧服务的密码登录 401 缺少 message_key，沿用两端现有的本地化词条。 */
function mapPasswordLoginError(error: unknown): never {
	if (!(error instanceof KitError) || error.status !== 401 || error.code !== "unauthorized" || error.messageKey)
		throw error;
	throw new KitError(error.code, error.message, {
		details: error.details,
		messageKey: "serverErrors.invalidCredentials",
		messageParams: error.messageParams,
		retryable: error.retryable,
		status: error.status,
	});
}

/** Demo configuration only. An external frontend replaces these paths and response mappings for its own backend. */
export function createExampleClient(request: RequestClient, mcpApps = false): KitClient {
	const headers = { [PROTOCOL_VERSION_HEADER]: PROTOCOL_VERSION };
	const json = { ...headers, "Content-Type": "application/json" };
	const session = (id: string) => `/api/kit/sessions/${encodeURIComponent(id)}`;
	const app = (id: string, callId: string) => `${session(id)}/mcp-apps/${encodeURIComponent(callId)}`;
	const query = (values: Record<string, string | number | boolean | undefined>) => {
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries(values))
			if (value !== undefined && value !== "") params.set(key, String(value));
		return params.size ? `?${params}` : "";
	};
	const body = (method: string, value?: unknown) => ({
		method,
		headers: json,
		...(value === undefined ? {} : { body: JSON.stringify(value) }),
	});
	const data = async <T>(response: Response): Promise<T> => (await response.json()).data as T;
	const oidcRequest = (endpoint: string, input: unknown) => ({
		path: `/api/kit/auth/oidc/${endpoint}`,
		init: { ...body("POST", input), credentials: "include" as const, headers: { ...json, "X-Kit-Session": "cookie" } },
	});
	const operations: ClientOperations = {
		...(mcpApps
			? ({
					mcpApp: {
						buildRequest: ([id, callId]) => ({ path: app(id, callId), init: { headers } }),
						mapResponse: async (response) => McpAppResourceSchema.parse(await data(response)),
					},
					callMcpAppTool: {
						buildRequest: ([id, callId, input]) => ({ path: `${app(id, callId)}/tools`, init: body("POST", input) }),
						mapResponse: async (response) => McpAppToolResultSchema.parse(await data(response)),
					},
				} satisfies ClientOperations)
			: {}),
		"auth.startOidc": { buildRequest: ([input]) => oidcRequest("start", input), mapResponse: data },
		"auth.completeOidc": { buildRequest: ([input]) => oidcRequest("complete", input), mapResponse: data },
		"auth.completeConfidentialOidcOnboarding": {
			buildRequest: ([input]) => oidcRequest("onboarding", input),
			mapResponse: data,
		},
		"auth.cancelOidc": { buildRequest: ([input]) => oidcRequest("cancel", input), mapResponse: () => undefined },
		"auth.loginWithCookie": {
			buildRequest: ([input]) => ({
				path: "/api/kit/auth/login",
				init: { ...body("POST", input), credentials: "include", headers: { ...json, "X-Kit-Session": "cookie" } },
			}),
			mapResponse: data,
		},
		"auth.exchangeOidcWithCookie": {
			buildRequest: ([token]) => ({
				path: "/api/kit/auth/oidc/exchange",
				init: {
					method: "POST",
					credentials: "include",
					headers: { ...headers, Authorization: `Bearer ${token}`, "X-Kit-Session": "cookie" },
				},
			}),
			mapResponse: data,
		},
		"auth.activity": {
			buildRequest: () => ({ path: "/api/kit/auth/activity", init: body("POST") }),
			mapResponse: data,
		},
		"auth.completeOidcOnboarding": {
			buildRequest: ([input]) => ({ path: "/api/kit/auth/oidc/onboarding", init: body("POST", input) }),
			mapResponse: data,
		},
		"auth.login": {
			buildRequest: ([input]) => ({ path: "/api/kit/auth/login", init: body("POST", input) }),
			mapResponse: data,
		},
		"auth.me": { buildRequest: () => ({ path: "/api/kit/auth/me", init: { headers } }), mapResponse: data },
		"auth.logout": {
			buildRequest: () => ({ path: "/api/kit/auth/logout", init: body("POST") }),
			mapResponse: () => undefined,
		},
		config: { buildRequest: () => ({ path: "/api/config", init: { headers } }), mapResponse: data },
		agents: { buildRequest: () => ({ path: "/api/kit/agents", init: { headers } }), mapResponse: data },
		agent: {
			buildRequest: ([slug]) => ({ path: `/api/kit/agents/${encodeURIComponent(slug)}`, init: { headers } }),
			mapResponse: data,
		},
		plaza: {
			buildRequest: ([input = {}]) => ({ path: `/api/kit/plaza${query(input)}`, init: { headers } }),
			mapResponse: data,
		},
		usageLimits: {
			buildRequest: ([input = {}]) => ({ path: `/api/kit/usage-limits${query(input)}`, init: { headers } }),
			mapResponse: data,
		},
		quota: {
			buildRequest: ([input = {}]) => ({ path: `/api/kit/quota${query(input)}`, init: { headers } }),
			mapResponse: data,
		},
		quotaRequests: { buildRequest: () => ({ path: "/api/kit/quota/requests", init: { headers } }), mapResponse: data },
		createQuotaRequest: {
			buildRequest: ([input]) => ({
				path: "/api/kit/quota/requests",
				init: body("POST", { requested_credits: input.requestedCredits, reason: input.reason }),
			}),
			mapResponse: data,
		},
		sessionAgents: { buildRequest: () => ({ path: "/api/kit/session-agents", init: { headers } }), mapResponse: data },
		sessions: {
			buildRequest: ([input = {}]) => ({
				path: `/api/kit/sessions${query({
					agent_slug: input.agentSlug,
					active_entry_only: input.activeEntryOnly ? true : undefined,
					limit: input.limit,
					page_token: input.pageToken,
					include_archived: input.includeArchived,
					q: input.q,
				})}`,
				init: { headers },
			}),
			mapResponse: async (response) => {
				const value = await response.json();
				return { sessions: value.data, nextPageToken: value.next_page_token };
			},
		},
		session: { buildRequest: ([id]) => ({ path: session(id), init: { headers } }), mapResponse: data },
		createSession: {
			buildRequest: ([input]) => ({
				path: "/api/kit/sessions",
				init: body("POST", { agent_slug: input.agentSlug, title: input.title, files: input.files }),
			}),
			mapResponse: data,
		},
		renameSession: {
			buildRequest: ([id, title]) => ({ path: session(id), init: body("PATCH", { title }) }),
			mapResponse: data,
		},
		sessionPlan: {
			buildRequest: ([id, action]) => ({ path: `${session(id)}/plan`, init: body("POST", { action }) }),
			mapResponse: data,
		},
		archiveSession: {
			buildRequest: ([id, confirmation]) => ({ path: `${session(id)}/archive`, init: body("POST", confirmation) }),
			mapResponse: data,
		},
		deleteSession: {
			buildRequest: ([id, confirmation]) => ({ path: session(id), init: body("DELETE", confirmation) }),
			mapResponse: data,
		},
		uploadFile: {
			buildRequest: ([file]) => {
				const form = new FormData();
				form.append("file", new Blob([file.bytes as BlobPart], { type: file.mimeType }), file.name);
				return { path: "/api/kit/files", init: { method: "POST", headers, body: form } };
			},
			mapResponse: data,
		},
		fileStatus: {
			buildRequest: ([id]) => ({ path: `/api/kit/files/${encodeURIComponent(id)}`, init: { headers } }),
			mapResponse: data,
		},
		downloadFile: {
			buildRequest: ([id, input = {}]) => ({
				path: `/api/kit/files/${encodeURIComponent(id)}/download${query({ session_id: input.sessionId })}`,
				init: { headers },
			}),
			mapResponse: (response) => response,
		},
	};
	const client = createKitClient({ request, operations });
	const cookieLogin = client.auth.loginWithCookie;
	return {
		...client,
		auth: {
			...client.auth,
			login: (...args) => client.auth.login(...args).catch(mapPasswordLoginError),
			loginWithCookie: cookieLogin && ((...args) => cookieLogin(...args).catch(mapPasswordLoginError)),
		},
	};
}
