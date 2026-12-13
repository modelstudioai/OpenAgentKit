import { Controller, Inject } from "@nestjs/common";
import {
	ApplyRequestSchema,
	CatalogAgentViewSchema,
	OperationViewSchema,
	PlanResponseSchema,
	WorkstationBootstrapSchema,
	WorkstationDraftInputSchema,
	WorkstationDraftSchema,
	WorkstationEnvironmentsSchema,
	WorkstationStatusSchema,
} from "@openagentkit/sdk/protocol";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { WorkstationAgentsService } from "../../service/personal/agents.ts";
import {
	WORKSTATION_BOOTSTRAP_PATH,
	WORKSTATION_STATUS_PATH,
	WorkstationAccess,
} from "../../utils/workstation-access.ts";

const tags = ["personal-workstation"];
const draftPath = "/api/personal/drafts/{draftId}";
const draftParameters = z.object({ draftId: z.string().min(1) });
const response = <Schema extends z.ZodType>(schema: Schema) => ({
	description: "个人工作台结果",
	content: { "application/json": { schema: z.object({ data: schema }) } },
});
const body = <Schema extends z.ZodType>(schema: Schema) => ({
	required: true,
	content: { "application/json": { schema } },
});

const bootstrap = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: WORKSTATION_BOOTSTRAP_PATH,
	tags,
	request: { body: body(WorkstationBootstrapSchema) },
	responses: { 200: response(WorkstationStatusSchema) },
});
const status = defineRoute({
	access: { kind: "member" },
	method: "get",
	path: WORKSTATION_STATUS_PATH,
	tags,
	responses: { 200: response(WorkstationStatusSchema) },
});
const environments = defineRoute({
	access: { kind: "member" },
	method: "get",
	path: "/api/personal/environments",
	tags,
	responses: { 200: response(WorkstationEnvironmentsSchema) },
});
const list = defineRoute({
	access: { kind: "member" },
	method: "get",
	path: "/api/personal/drafts",
	tags,
	responses: { 200: response(z.array(WorkstationDraftSchema)) },
});
const create = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: "/api/personal/drafts",
	tags,
	responses: { 200: response(WorkstationDraftSchema) },
});
const get = defineRoute({
	access: { kind: "member" },
	method: "get",
	path: draftPath,
	tags,
	request: { params: draftParameters },
	responses: { 200: response(WorkstationDraftSchema) },
});
const save = defineRoute({
	access: { kind: "member" },
	method: "put",
	path: draftPath,
	tags,
	request: { params: draftParameters, body: body(WorkstationDraftInputSchema) },
	responses: { 200: response(WorkstationDraftSchema) },
});
const plan = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: `${draftPath}/plan`,
	tags,
	request: { params: draftParameters },
	responses: { 200: response(PlanResponseSchema) },
});
const publish = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: `${draftPath}/publish`,
	tags,
	request: { params: draftParameters, body: body(ApplyRequestSchema) },
	responses: { 202: response(z.object({ operation_id: z.string() })) },
});
const operation = defineRoute({
	access: { kind: "member" },
	method: "get",
	path: "/api/personal/operations/{operationId}",
	tags,
	request: { params: z.object({ operationId: z.string().min(1) }) },
	responses: { 200: response(OperationViewSchema) },
});
const finalize = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: `${draftPath}/finalize`,
	tags,
	request: { params: draftParameters },
	responses: { 200: response(WorkstationDraftSchema) },
});
const listingPlan = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: `${draftPath}/listing/plan`,
	tags,
	request: { params: draftParameters },
	responses: { 200: response(PlanResponseSchema) },
});
const listing = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: `${draftPath}/listing`,
	tags,
	request: { params: draftParameters, body: body(ApplyRequestSchema) },
	responses: { 200: response(CatalogAgentViewSchema) },
});

@Controller()
export class WorkstationController {
	constructor(
		@Inject(WorkstationAccess) private readonly access: WorkstationAccess,
		@Inject(WorkstationAgentsService) private readonly agents: WorkstationAgentsService,
	) {}

	@KitRoute(bootstrap)
	bootstrap(@KitInput() request: KitRequest<typeof bootstrap>) {
		request.setHeader("Set-Cookie", this.access.exchange(request.input.ticket));
		return request.json({ data: { connection: this.access.connection } }, 200);
	}

	@KitRoute(status)
	status(@KitInput() request: KitRequest<typeof status>) {
		return request.json({ data: { connection: this.access.connection } }, 200);
	}

	@KitRoute(environments)
	async environments(@KitInput() request: KitRequest<typeof environments>) {
		return request.json({ data: await this.agents.environments() }, 200);
	}

	@KitRoute(list)
	async list(@KitInput() request: KitRequest<typeof list>) {
		return request.json({ data: await this.agents.list() }, 200);
	}

	@KitRoute(create)
	async create(@KitInput() request: KitRequest<typeof create>) {
		return request.json({ data: await this.agents.create() }, 200);
	}

	@KitRoute(get)
	async get(@KitInput() request: KitRequest<typeof get>) {
		return request.json({ data: await this.agents.get(request.params.draftId) }, 200);
	}

	@KitRoute(save)
	async save(@KitInput() request: KitRequest<typeof save>) {
		return request.json({ data: await this.agents.save(request.params.draftId, request.input) }, 200);
	}

	@KitRoute(plan)
	async plan(@KitInput() request: KitRequest<typeof plan>) {
		return request.json({ data: PlanResponseSchema.parse(await this.agents.plan(request.params.draftId)) }, 200);
	}

	@KitRoute(publish)
	async publish(@KitInput() request: KitRequest<typeof publish>) {
		return request.json({ data: await this.agents.publish(request.params.draftId, request.input) }, 202);
	}

	@KitRoute(operation)
	async operation(@KitInput() request: KitRequest<typeof operation>) {
		return request.json({ data: await this.agents.operation(request.params.operationId) }, 200);
	}

	@KitRoute(finalize)
	async finalize(@KitInput() request: KitRequest<typeof finalize>) {
		return request.json({ data: await this.agents.finalize(request.params.draftId) }, 200);
	}

	@KitRoute(listingPlan)
	async listingPlan(@KitInput() request: KitRequest<typeof listingPlan>) {
		return request.json({ data: await this.agents.planListing(request.params.draftId) }, 200);
	}

	@KitRoute(listing)
	async listing(@KitInput() request: KitRequest<typeof listing>) {
		return request.json({ data: await this.agents.listAgent(request.params.draftId, request.input) }, 200);
	}
}
