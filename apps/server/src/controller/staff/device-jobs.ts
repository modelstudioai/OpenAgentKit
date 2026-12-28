import { Controller, Inject } from "@nestjs/common";
import {
	DeviceAgentSchema,
	type DeviceDispatchService,
	DeviceNameSchema,
	DeviceReadySchema,
	DeviceScopeSchema,
	DeviceSecretSchema,
} from "@openagentkit/device-server";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { KIT_DEVICE_DISPATCH } from "../../utils/injection-tokens.ts";
import { agentTask, empty, errors, invalidInput, jsonBody, project, reply, timestamp } from "./device-routes.ts";

const member = { access: { kind: "member", requiresDeviceWorker: true } as const, tags: ["kit"] };
const sessionId = z
	.string()
	.min(1)
	.max(256)
	.regex(/^[A-Za-z0-9_-]+$/);
const jobId = z.uuid();
const invitation = z.object({ code: DeviceSecretSchema, expiresAt: timestamp });
const devices = z.array(
	z.object({
		...DeviceScopeSchema.shape,
		deviceId: z.uuid(),
		ready: DeviceReadySchema,
		lastSeen: timestamp,
		revoked: z.boolean(),
	}),
);
const job = z
	.object({
		jobId,
		deviceId: z.uuid(),
		project: DeviceNameSchema,
		agent: DeviceAgentSchema,
		sessionId,
		round: z.string(),
		turnEventId: z.string(),
		requestEventId: z.string(),
		callId: z.string(),
		write: z.boolean(),
		approvalRequired: z.boolean(),
		state: z.string(),
		expiresAt: timestamp,
		startedAt: timestamp.optional(),
		leaseUntil: timestamp.optional(),
		receipt: z.string().optional(),
		outputEventId: z.string().optional(),
	})
	.openapi("DeviceJob");
const submitted = z.object({ round: z.string(), turnEventId: z.string() });
const preview = z.object(agentTask);
const ok = z.object({ ok: z.literal(true) });
const inviteRoute = defineRoute({
	...member,
	method: "post",
	path: "/api/kit/devices/invite",
	request: { query: empty, body: jsonBody(DeviceScopeSchema) },
	responses: { 200: reply("一次性配对邀请及过期时间", invitation), ...errors },
});
const listRoute = defineRoute({
	...member,
	method: "get",
	path: "/api/kit/devices",
	request: { query: empty },
	responses: { 200: reply("本人配对的设备及已就绪执行器", devices), ...errors },
});
const revokeRoute = defineRoute({
	...member,
	method: "post",
	path: "/api/kit/devices/{deviceId}/revoke",
	request: { params: z.object({ deviceId: z.uuid() }), query: empty, body: { ...jsonBody(empty), required: false } },
	responses: { 200: reply("已撤销设备许可", ok), ...errors },
});
const submitRoute = defineRoute({
	...member,
	method: "post",
	path: "/api/kit/device-jobs",
	request: {
		query: empty,
		body: jsonBody(
			z.strictObject({
				sessionId,
				text: z
					.string()
					.min(1)
					.max(12000)
					.refine((s) => s.trim().length > 0),
				clientMessageId: z
					.string()
					.min(1)
					.max(128)
					.refine((s) => s.trim().length > 0),
				previousJobId: jobId.optional(),
				deviceId: z.uuid().optional(),
			}),
		),
	},
	responses: { 202: reply("已受理的 MA 轮次与用户消息回执", submitted), ...errors },
});
const jobsRoute = defineRoute({
	...member,
	method: "get",
	path: "/api/kit/device-jobs",
	request: { query: z.strictObject({ sessionId: sessionId.optional() }) },
	responses: { 200: reply("本人的设备任务状态", z.array(job)), ...errors },
});
const jobRequest = { params: z.object({ jobId }), query: empty };
const actionRequest = { ...jobRequest, body: { ...jsonBody(empty), required: false } };
const previewRoute = defineRoute({
	...member,
	method: "get",
	path: "/api/kit/device-jobs/{jobId}/preview",
	request: jobRequest,
	responses: { 200: reply("本轮任务执行内容预览", preview), ...errors },
});
const approveRoute = defineRoute({
	...member,
	method: "post",
	path: "/api/kit/device-jobs/{jobId}/approve",
	request: actionRequest,
	responses: { 200: reply("批准本人的设备任务", job), ...errors },
});
const cancelRoute = defineRoute({
	...member,
	method: "post",
	path: "/api/kit/device-jobs/{jobId}/cancel",
	request: actionRequest,
	responses: { 200: reply("提交取消后的任务状态", job), ...errors },
});

@Controller()
export class DeviceJobsController {
	constructor(@Inject(KIT_DEVICE_DISPATCH) private readonly dispatch: DeviceDispatchService) {}

	@KitRoute(inviteRoute, invalidInput)
	async invite(@KitInput() req: KitRequest<typeof inviteRoute>) {
		return req.json({ data: project(invitation, await this.dispatch.invite(req.identity.subjectId, req.input)) });
	}

	@KitRoute(listRoute, invalidInput)
	async list(@KitInput() req: KitRequest<typeof listRoute>) {
		return req.json({ data: project(devices, await this.dispatch.devices(req.identity.subjectId)) });
	}

	@KitRoute(revokeRoute, invalidInput)
	async revoke(@KitInput() req: KitRequest<typeof revokeRoute>) {
		return req.json({ data: project(ok, await this.dispatch.revoke(req.identity.subjectId, req.params.deviceId)) });
	}

	@KitRoute(submitRoute, invalidInput)
	async submit(@KitInput() req: KitRequest<typeof submitRoute>) {
		return req.json({ data: project(submitted, await this.dispatch.submit(req.identity.subjectId, req.input)) }, 202);
	}

	@KitRoute(jobsRoute, invalidInput)
	async jobs(@KitInput() req: KitRequest<typeof jobsRoute>) {
		return req.json({
			data: project(z.array(job), await this.dispatch.jobs(req.identity.subjectId, req.query.sessionId)),
		});
	}

	@KitRoute(previewRoute, invalidInput)
	async preview(@KitInput() req: KitRequest<typeof previewRoute>) {
		return req.json({ data: project(preview, await this.dispatch.preview(req.identity.subjectId, req.params.jobId)) });
	}

	@KitRoute(approveRoute, invalidInput)
	async approve(@KitInput() req: KitRequest<typeof approveRoute>) {
		return req.json({ data: project(job, await this.dispatch.approve(req.identity.subjectId, req.params.jobId)) });
	}

	@KitRoute(cancelRoute, invalidInput)
	async cancel(@KitInput() req: KitRequest<typeof cancelRoute>) {
		return req.json({ data: project(job, await this.dispatch.cancel(req.identity.subjectId, req.params.jobId)) });
	}
}
