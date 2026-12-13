import { resolveApiBaseUrl } from "@openagentkit/sdk/config";
import {
	type ApplyRequest,
	type CatalogAgentView,
	errorFromResponse,
	isProtocolCompatible,
	KitError,
	type KitRuntimeConfig,
	type OperationView,
	type PlanResponse,
	PROTOCOL_VERSION,
	PROTOCOL_VERSION_HEADER,
	type WorkstationConnection,
	type WorkstationDraft,
	type WorkstationDraftInput,
	WorkstationEnvironmentsSchema,
	WorkstationStatusSchema,
} from "@openagentkit/sdk/protocol";
import { createRequest, type RequestClient } from "@openagentkit/sdk/request";

const draftPath = (id: string) => `/api/personal/drafts/${encodeURIComponent(id)}`;
const statusPath = "/api/personal/status";

function json(method: string, value?: unknown): RequestInit {
	return {
		method,
		...(value === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }),
	};
}

function createWorkstationApi(request: RequestClient, connection: WorkstationConnection) {
	const data = async <T>(path: string, init?: RequestInit) => (await request.json<{ data: T }>(path, init)).data;
	return {
		connection,
		async environments(signal: AbortSignal) {
			return WorkstationEnvironmentsSchema.parse(await data("/api/personal/environments", { signal }));
		},
		drafts: (signal?: AbortSignal) => data<WorkstationDraft[]>("/api/personal/drafts", { signal }),
		draft: (id: string, signal?: AbortSignal) => data<WorkstationDraft>(draftPath(id), { signal }),
		create: () => data<WorkstationDraft>("/api/personal/drafts", json("POST")),
		save: (id: string, input: WorkstationDraftInput) => data<WorkstationDraft>(draftPath(id), json("PUT", input)),
		plan: (id: string) => data<PlanResponse>(`${draftPath(id)}/plan`, json("POST")),
		publish: (id: string, input: ApplyRequest) =>
			data<{ operation_id: string }>(`${draftPath(id)}/publish`, json("POST", input)),
		operation: (id: string, signal?: AbortSignal) =>
			data<OperationView>(`/api/personal/operations/${encodeURIComponent(id)}`, { signal }),
		finalize: (id: string) => data<WorkstationDraft>(`${draftPath(id)}/finalize`, json("POST")),
		planListing: (id: string) => data<PlanResponse>(`${draftPath(id)}/listing/plan`, json("POST")),
		listAgent: (id: string, input: ApplyRequest) =>
			data<CatalogAgentView>(`${draftPath(id)}/listing`, json("POST", input)),
	};
}

export type WorkstationApi = ReturnType<typeof createWorkstationApi>;

export async function bootWorkstation() {
	const ticket = new URLSearchParams(location.hash.slice(1)).get("ticket");
	if (ticket !== null) {
		const params = new URLSearchParams(location.search);
		const landing = location.pathname === "/" && !params.has("view") && !params.has("agent");
		history.replaceState(null, "", `${landing ? "/plaza" : location.pathname}${location.search}`);
	}
	const options = { mapHttpError: errorFromResponse, headers: () => ({ [PROTOCOL_VERSION_HEADER]: PROTOCOL_VERSION }) };
	const probe = createRequest({ ...options, baseUrl: resolveApiBaseUrl() });
	const { data: config } = await probe.json<{ data: KitRuntimeConfig }>("/api/config");
	if (!isProtocolCompatible(config.protocolVersion)) throw new KitError("conflict", "Kit protocol version mismatch");
	const baseUrl = resolveApiBaseUrl(undefined, config);
	const request = createRequest({ ...options, baseUrl });
	let result: { data: unknown };
	try {
		result = await request.json(
			ticket ? "/api/personal/bootstrap" : statusPath,
			ticket ? json("POST", { ticket }) : undefined,
		);
	} catch (error) {
		if (!ticket || !(error instanceof KitError) || error.code !== "unauthorized") throw error;
		result = await request.json(statusPath);
	}
	const { connection } = WorkstationStatusSchema.parse(result.data);
	return { api: createWorkstationApi(request, connection), baseUrl, config };
}

export type WorkstationBoot = Awaited<ReturnType<typeof bootWorkstation>>;
