import { KitError, PROTOCOL_VERSION, PROTOCOL_VERSION_HEADER } from "@openagentkit/sdk/protocol";
import { type ClientOperations, createKitClient, type KitClient } from "@openagentkit/sdk/providers/kit";
import type { RequestClient } from "@openagentkit/sdk/request";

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
	const operations: ClientOperations = {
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
		listLocalJobs: {
			buildRequest: ([id]) => ({ path: `${session(id)}/local-jobs`, init: { headers } }),
			mapResponse: data,
		},
		localJobLogs: {
			buildRequest: ([id, jobId]) => ({
				path: `${session(id)}/local-jobs/${encodeURIComponent(jobId)}/logs`,
				init: { headers },
			}),
			mapResponse: data,
		},
		stopLocalJob: {
			buildRequest: ([id, jobId]) => ({
				path: `${session(id)}/local-jobs/${encodeURIComponent(jobId)}/stop`,
				init: body("POST"),
			}),
			mapResponse: data,
		},
		getLocalWorkspace: {
			buildRequest: ([target]) => ({
				path: `/api/kit/local-workspace${query({ agent_slug: target.agentSlug, session_id: target.sessionId })}`,
				init: { headers },
			}),
			mapResponse: data,
		},
		pickLocalWorkspace: {
			buildRequest: ([target]) => ({
				path: "/api/kit/local-workspace/pick",
				init: body("POST", { agent_slug: target.agentSlug, session_id: target.sessionId, kind: target.kind }),
			}),
			mapResponse: data,
		},
		clearLocalWorkspace: {
			buildRequest: ([target]) => ({
				path: `/api/kit/local-workspace${query({ agent_slug: target.agentSlug, session_id: target.sessionId })}`,
				init: { method: "DELETE", headers },
			}),
			mapResponse: () => undefined,
		},
		sessionAgents: { buildRequest: () => ({ path: "/api/kit/session-agents", init: { headers } }), mapResponse: data },
		sessions: {
			buildRequest: ([input = {}]) => ({
				path: `/api/kit/sessions${query({ agent_slug: input.agentSlug, limit: input.limit, page_token: input.pageToken, include_archived: input.includeArchived, q: input.q })}`,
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
				init: body("POST", {
					agent_slug: input.agentSlug,
					title: input.title,
					files: input.files,
					initial_message: input.initialMessage,
					local_workspace: input.localWorkspace,
				}),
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
	return {
		...client,
		auth: {
			...client.auth,
			login: (...args) =>
				client.auth.login(...args).catch((error: unknown) => {
					if (
						!(error instanceof KitError) ||
						error.status !== 401 ||
						error.code !== "unauthorized" ||
						error.messageKey
					) {
						throw error;
					}
					// 旧版 Kit Server 的登录 401 缺少 message_key，补齐后沿用现有本地化。
					throw new KitError(error.code, error.message, {
						details: error.details,
						messageKey: "serverErrors.invalidCredentials",
						messageParams: error.messageParams,
						retryable: error.retryable,
						status: error.status,
					});
				}),
		},
	};
}
