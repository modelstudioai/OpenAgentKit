import { Controller, Inject } from "@nestjs/common";
import {
	type DeviceDispatchService,
	DeviceReadySchema,
	DeviceRefSchema,
	DeviceScopeSchema,
	DeviceSecretSchema,
} from "@openagentkit/device-server";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { KIT_DEVICE_DISPATCH } from "../../utils/injection-tokens.ts";
import { agentTask, empty, errors, invalidInput, jsonBody, project, reply, timestamp } from "./device-routes.ts";

const paired = z.object({ deviceId: z.uuid(), token: DeviceSecretSchema, scope: DeviceScopeSchema });
const heartbeat = z.object({
	cancelled: z.boolean(),
	supportsPlanning: z.boolean().optional(),
	lookup: z.object({ id: z.uuid(), path: z.string() }).optional(),
});
const assignment = z
	.object({
		...DeviceRefSchema.shape,
		...agentTask,
		plan: z.literal(true).optional(),
		previousJobId: z.uuid().optional(),
		deviceId: z.uuid(),
		expiresAt: timestamp,
	})
	.nullable();
const ok = z.object({ ok: z.literal(true) });
const delivery = z.object({ receipt: z.string(), state: z.string(), settled: z.boolean() });

function workerRoute<Schema extends z.ZodType>(
	path: string,
	input: Schema,
	response: z.ZodType,
	description: string,
	credential: "pair" | "device" = "device",
) {
	return defineRoute({
		access: { kind: "worker", credential },
		method: "post",
		path,
		tags: ["kit"],
		request: { query: empty, body: jsonBody(input) },
		responses: { 200: reply(description, response), ...errors },
	});
}
const pairRoute = workerRoute(
	"/api/kit/device-worker/pair",
	z.strictObject({ code: DeviceSecretSchema }),
	paired,
	"消费一次性配对码并签发设备令牌",
	"pair",
);
const heartbeatRoute = workerRoute(
	"/api/kit/device-worker/heartbeat",
	z.strictObject({
		ready: DeviceReadySchema,
		ref: DeviceRefSchema.optional(),
		lookup: z.boolean().optional(),
		match: z.strictObject({ id: z.uuid(), found: z.boolean() }).optional(),
	}),
	heartbeat,
	"更新就绪状态并核对取消信号",
);
const claimRoute = workerRoute(
	"/api/kit/device-worker/claim",
	z.strictObject({
		supportsResume: z.boolean().optional(),
		supportsPlanning: z.boolean().optional(),
		waitMs: z.number().int().min(0).max(15000).optional(),
	}),
	assignment,
	"领取当前设备任务，暂无任务时返回 null",
);
const ackRoute = workerRoute("/api/kit/device-worker/ack", DeviceRefSchema, ok, "确认任务已持久接收");
const rejectRoute = workerRoute(
	"/api/kit/device-worker/reject",
	z.strictObject({ ...DeviceRefSchema.shape, reason: z.enum(["read_only", "invalid_target"]) }),
	ok,
	"本机在开工前拒绝不支持或无法访问的目标",
);
const startRoute = workerRoute("/api/kit/device-worker/start", DeviceRefSchema, ok, "核验当前任务并取得启动许可");
const resultRoute = workerRoute(
	"/api/kit/device-worker/result",
	z.strictObject({
		...DeviceRefSchema.shape,
		status: z.enum(["done", "failed", "cancelled", "unknown"]),
		text: z.string().min(1).max(24000),
	}),
	delivery,
	"交付任务终态及回执",
);

@Controller()
export class DeviceWorkerController {
	constructor(@Inject(KIT_DEVICE_DISPATCH) private readonly dispatch: DeviceDispatchService) {}

	@KitRoute(pairRoute, invalidInput)
	async pair(@KitInput() req: KitRequest<typeof pairRoute>) {
		return req.json({ data: project(paired, await this.dispatch.pair(req.input)) });
	}

	@KitRoute(heartbeatRoute, invalidInput)
	async heartbeat(@KitInput() req: KitRequest<typeof heartbeatRoute>) {
		return req.json({ data: project(heartbeat, await this.dispatch.heartbeat(req.workerToken, req.input)) });
	}

	@KitRoute(claimRoute, invalidInput)
	async claim(@KitInput() req: KitRequest<typeof claimRoute>) {
		return req.json({ data: project(assignment, await this.dispatch.claim(req.workerToken, req.input, req.signal)) });
	}

	@KitRoute(ackRoute, invalidInput)
	async acknowledge(@KitInput() req: KitRequest<typeof ackRoute>) {
		return req.json({ data: project(ok, await this.dispatch.ack(req.workerToken, req.input)) });
	}

	@KitRoute(rejectRoute, invalidInput)
	async reject(@KitInput() req: KitRequest<typeof rejectRoute>) {
		return req.json({ data: project(ok, await this.dispatch.reject(req.workerToken, req.input)) });
	}

	@KitRoute(startRoute, invalidInput)
	async start(@KitInput() req: KitRequest<typeof startRoute>) {
		return req.json({ data: project(ok, await this.dispatch.start(req.workerToken, req.input)) });
	}

	@KitRoute(resultRoute, invalidInput)
	async result(@KitInput() req: KitRequest<typeof resultRoute>) {
		return req.json({ data: project(delivery, await this.dispatch.result(req.workerToken, req.input)) });
	}
}
