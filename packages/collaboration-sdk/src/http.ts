import { createRequest } from "@openagentkit/sdk/request";
import { type ClientOptions, CollaborationError, isObject } from "./types.js";

export function centerUrls(baseUrl: string) {
	const url = new URL(baseUrl);
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
		throw new CollaborationError("invalid_center_url");
	}
	const http = url.href.replace(/\/+$/, "");
	const ws = `${http.replace(/^http/, "ws")}/v1/runtime`;
	return { http, ws };
}

export function createCenterRequest(baseUrl: string, fetchImpl: ClientOptions["fetchImpl"]) {
	const request = createRequest({
		baseUrl,
		fetchImpl,
		async mapHttpError(response) {
			const body: unknown = await response.json().catch(() => null);
			const code =
				isObject(body) && isObject(body.error) && typeof body.error.code === "string" ? body.error.code : "http_error";
			return new CollaborationError(code, response.status);
		},
	});
	return async <T>(
		path: string,
		options: { token?: string; body?: object; method?: string; signal?: AbortSignal } = {},
	) => {
		const { token, body, method = body ? "POST" : "GET", signal } = options;
		const headers: Record<string, string> = { accept: "application/json" };
		if (token) headers.authorization = `Bearer ${token}`;
		if (body) headers["content-type"] = "application/json";
		const timeout = AbortSignal.timeout(15_000);
		const reply = await request.json<{ data: T }>(path, {
			method,
			headers,
			body: body && JSON.stringify(body),
			redirect: "error",
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		});
		if (!isObject(reply) || !("data" in reply)) throw new CollaborationError("invalid_response");
		return reply.data;
	};
}
