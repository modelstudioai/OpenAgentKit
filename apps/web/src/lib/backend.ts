import {
	ClarificationStateSchema,
	InboxSchema,
	InboxUpdateResponseSchema,
	KitError,
	LocalToolStateSchema,
	PROTOCOL_VERSION,
	PROTOCOL_VERSION_HEADER,
	SendMessageResponseSchema,
	SkydiveResultSchema,
} from "@openagentkit/sdk/protocol";
import { type ClientOperations, createKitClient, type KitClient } from "@openagentkit/sdk/providers/kit";
import type { RequestClient } from "@openagentkit/sdk/request";

/** 只标记密码登录接口明确拒绝的凭据，不把会话失效、企业认证或网关错误当成密码错误。 */
export class InvalidMemberCredentials extends KitError {}

function mapPasswordLoginError(error: unknown): never {
	if (!(error instanceof KitError) || error.status !== 401 || error.code !== "unauthorized") throw error;
	// 旧版 Kit 没有 message_key，仅兼容该接口原有的凭据错误文案。
	const legacy = !error.messageKey && error.message === "用户名或密码错误";
	if (!legacy && error.messageKey !== "serverErrors.invalidCredentials") throw error;
	throw new InvalidMemberCredentials(error.code, error.message, {
		details: error.details,
		messageKey: "serverErrors.invalidCredentials",
		messageParams: error.messageParams,
		retryable: error.retryable,
		status: error.status,
	});
}

/** Demo configuration only. An external frontend replaces these paths and response mappings for its own backend. */
export function createExampleClient(request: RequestClient): KitClient {
	const headers = { [PROTOCOL_VERSION_HEADER]: PROTOCOL_VERSION };
	const json = { ...headers, "Content-Type": "application/json" };
	const session = (id: string) => `/api/kit/sessions/${encodeURIComponent(id)}`;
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
		"auth.startOidc": { buildRequest: ([input]) => oidcRequest("start", input), mapResponse: data },
		"auth.completeOidc": { buildRequest: ([input]) => oidcRequest("complete", input), mapResponse: data },
		"auth.completeConfidentialOidcOnboarding": {
			buildRequest: ([input]) => oidcRequest("onboarding", input),
			mapResponse: data,
		},
		"auth.cancelOidc": { buildRequest: ([input]) => oidcRequest("cancel", input), mapResponse: () => undefined },
		"auth.register": {
			buildRequest: ([input]) => ({
				path: "/api/kit/auth/register",
				init: { ...body("POST", input), credentials: "include", headers: { ...json, "X-Kit-Session": "cookie" } },
			}),
			mapResponse: (response) => {
				if (response.status !== 204) throw new Error("无法确认注册结果");
			},
		},
		"auth.loginWithCookie": {
			buildRequest: ([input]) => ({
				path: "/api/kit/auth/login",
				init: { ...body("POST", input), credentials: "include", headers: { ...json, "X-Kit-Session": "cookie" } },
			}),
			mapResponse: data,
		},
		"auth.updatePassword": {
			buildRequest: ([input]) => ({
				path: "/api/kit/auth/password",
				init: { ...body("POST", input), credentials: "include", headers: { ...json, "X-Kit-Session": "cookie" } },
			}),
			mapResponse: data,
		},
		"auth.exchangeOidcWithCookie": {
			buildRequest: ([token, , linkSessionId]) => ({
				path: "/api/kit/auth/oidc/exchange",
				init: {
					method: "POST",
					credentials: "include",
					body: linkSessionId === undefined ? undefined : JSON.stringify({ link_session_id: linkSessionId }),
					headers: {
						...(linkSessionId === undefined ? headers : json),
						Authorization: `Bearer ${token}`,
						"X-Kit-Session": "cookie",
					},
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
		clarifications: {
			buildRequest: ([id]) => ({ path: `${session(id)}/clarifications`, init: { headers } }),
			mapResponse: async (response) => ClarificationStateSchema.parse(await data(response)),
		},
		submitClarification: {
			buildRequest: ([id, input]) => ({ path: `${session(id)}/clarifications/responses`, init: body("POST", input) }),
			mapResponse: data,
		},
		sendMessage: {
			buildRequest: ([id, input]) => ({ path: `${session(id)}/messages`, init: body("POST", input) }),
			mapResponse: async (r) => SendMessageResponseSchema.parse(await data(r)),
		},
		skydive: {
			buildRequest: ([id, input]) => ({ path: `${session(id)}/skydive`, init: body("POST", input) }),
			mapResponse: async (r) => SkydiveResultSchema.parse(await data(r)),
		},
		inbox: {
			buildRequest: ([id]) => ({ path: `${session(id)}/inbox`, init: { headers } }),
			mapResponse: async (r) => InboxSchema.parse(await data(r)),
		},
		updateInbox: {
			buildRequest: ([id, input]) => ({ path: `${session(id)}/inbox`, init: body("POST", input) }),
			mapResponse: async (r) => InboxUpdateResponseSchema.parse(await data(r)),
		},
		localTools: {
			buildRequest: ([id]) => ({ path: `${session(id)}/local-tools`, init: { headers } }),
			mapResponse: async (response) => LocalToolStateSchema.parse(await data(response)),
		},
		submitLocalToolOutput: {
			buildRequest: ([id, input]) => ({ path: `${session(id)}/local-tools/outputs`, init: body("POST", input) }),
			mapResponse: data,
		},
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
		setSessionSteer: {
			buildRequest: ([id, enabled]) => ({ path: session(id), init: body("PATCH", { text_steer_enabled: enabled }) }),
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
