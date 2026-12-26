import { Controller, Inject } from "@nestjs/common";
import type { DeviceApplication } from "@openagentkit/device-sdk/channel";
import { DeviceAgentSchema, type DeviceDispatchService } from "@openagentkit/device-server";
import { KitError } from "@openagentkit/sdk/protocol";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { KIT_DEVICE_APP, KIT_DEVICE_DISPATCH } from "../../utils/injection-tokens.ts";
import { empty, errors, invalidInput, jsonBody, reply } from "./device-routes.ts";

const member = {
	access: { kind: "member", requiresDeviceWorker: true } as const,
	tags: ["kit"],
	method: "post" as const,
};
const invoke = defineRoute({
	...member,
	path: "/api/kit/device-app/invoke",
	request: {
		query: empty,
		body: jsonBody(
			z.strictObject({
				action: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
				input: z.unknown().optional(),
			}),
		),
	},
	responses: { 200: reply("当前成员应用操作结果", z.unknown()), ...errors },
});
const exchange = defineRoute({
	access: { kind: "worker", credential: "device" },
	method: "post",
	path: "/api/kit/device-worker/exchange",
	tags: ["kit"],
	request: { query: empty, body: jsonBody(z.strictObject({ input: z.unknown() })) },
	responses: { 200: reply("已另行授权的设备应用响应", z.unknown()), ...errors },
});
const preference = defineRoute({
	...member,
	path: "/api/kit/devices/{deviceId}/default",
	request: {
		params: z.object({ deviceId: z.uuid() }),
		query: empty,
		body: jsonBody(z.strictObject({ agent: DeviceAgentSchema })),
	},
	responses: { 200: reply("设备默认执行器已更新", z.object({ ok: z.literal(true) })), ...errors },
});

/** 仅装配受信宿主时开放。身份来自 Kit 成员会话，应用另行核对组织和动作白名单。 */
@Controller()
export class DeviceApplicationController {
	constructor(
		@Inject(KIT_DEVICE_APP) private readonly app: DeviceApplication,
		@Inject(KIT_DEVICE_DISPATCH) private readonly dispatch: DeviceDispatchService,
	) {}
	@KitRoute(exchange, invalidInput)
	async exchange(@KitInput() req: KitRequest<typeof exchange>) {
		const channel = this.app.deviceChannel;
		if (!channel) throw new KitError("not_found", "未启用设备应用通道");
		const authorize = async () => {
			const device = await this.dispatch.applicationDevice(req.workerToken);
			if (channel.accepts(device) !== true) throw new KitError("forbidden", "未授予此设备应用权限");
			return device;
		};
		const device = await authorize();
		let value: unknown;
		try {
			value = await channel.exchange(device, req.input.input, req.signal);
		} catch {
			throw new KitError("conflict", "设备应用操作未确认，请按原请求查询");
		}
		await authorize();
		return req.json({ data: value ?? null });
	}

	@KitRoute(invoke, invalidInput)
	async invoke(@KitInput() req: KitRequest<typeof invoke>) {
		try {
			const value = await this.app.invoke(req.identity.subjectId, req.input.action, req.input.input);
			return req.json({ data: value ?? null });
		} catch (error) {
			if (error instanceof KitError) throw error;
			throw new KitError("conflict", "应用未确认操作，请核对任务状态与账号授权");
		}
	}
	@KitRoute(preference, invalidInput)
	async preference(@KitInput() req: KitRequest<typeof preference>) {
		this.dispatch.setDefault(req.identity.subjectId, req.params.deviceId, req.input.agent);
		return req.json({ data: { ok: true } });
	}
}
