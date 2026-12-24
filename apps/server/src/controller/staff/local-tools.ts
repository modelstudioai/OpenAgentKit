import { Controller, Inject } from "@nestjs/common";
import {
	ComputerUseAuthorizationSchema,
	ComputerUseCallIdentitySchema,
	ComputerUseRecipientProofSchema,
	ComputerUseTaskSchema,
	LocalToolOutputSchema,
	LocalToolStateSchema,
} from "@openagentkit/sdk/protocol";
import { ProtocolVersionHeadersSchema } from "../../http/protocol-header.ts";
import type { KitRequest } from "../../http/request.ts";
import { defineRoute, KitInput, KitRoute } from "../../http/routes.ts";
import { z } from "../../http/schemas.ts";
import { KitSessionService } from "../../service/staff/kit-sessions.ts";

const error = {
	description: "本地工具操作未通过会话授权、状态或 Provider 校验",
	content: {
		"application/json": {
			schema: z.object({ error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean() }) }),
		},
	},
};
const errors = { 400: error, 401: error, 403: error, 404: error, 409: error, 428: error, 429: error, 502: error };
const path = "/api/kit/sessions/{sessionId}/local-tools";
const request = { headers: ProtocolVersionHeadersSchema, params: z.object({ sessionId: z.string() }) };
const responses = {
	200: {
		description: "会话是否支持预置的本地 Function 与当前待办",
		content: { "application/json": { schema: z.object({ data: LocalToolStateSchema }) } },
	},
	...errors,
};

const list = defineRoute({ access: { kind: "member" }, method: "get", path, tags: ["kit"], request, responses });
const output = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: "/api/kit/sessions/{sessionId}/local-tools/outputs",
	tags: ["kit"],
	request: { ...request, body: { content: { "application/json": { schema: LocalToolOutputSchema } } } },
	responses: {
		202: {
			description: "回填已受理，后续执行以 Provider 事件为准",
			content: { "application/json": { schema: z.object({ data: z.object({ event_ids: z.array(z.string()) }) }) } },
		},
		...errors,
	},
});

const textPart = z.strictObject({ type: z.literal("text"), text: z.string().max(60_000) });
const imagePart = z.strictObject({
	type: z.literal("image_url"),
	image_url: z.strictObject({
		url: z
			.string()
			.max(750_000)
			.regex(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/),
	}),
});
const completion = z.strictObject({
	model: z.literal("qwen3.8-flash"),
	stream: z.literal(true),
	messages: z
		.array(
			z.strictObject({
				role: z.enum(["system", "user", "assistant"]),
				content: z.union([
					z.string().max(60_000),
					z
						.array(z.union([textPart, imagePart]))
						.min(1)
						.max(8),
				]),
			}),
		)
		.min(1)
		.max(48),
	max_tokens: z.number().int().min(1).max(8192),
	temperature: z.number().min(0).max(2).optional(),
	stream_options: z.strictObject({ include_usage: z.boolean() }).optional(),
});
const authorization = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: `${path}/computer-use/authorization`,
	tags: ["kit"],
	request: {
		...request,
		body: {
			content: {
				"application/json": {
					schema: z.union([
						z.strictObject({
							call: ComputerUseCallIdentitySchema,
							task: ComputerUseTaskSchema,
							confirm_token: z.string().min(1).max(4096).optional(),
							recipient_proof: ComputerUseRecipientProofSchema.optional(),
						}),
						z.strictObject({
							call: ComputerUseCallIdentitySchema,
							task: ComputerUseTaskSchema,
							commit_token: ComputerUseAuthorizationSchema,
							recipient_proof: ComputerUseRecipientProofSchema,
						}),
						z.strictObject({ call: ComputerUseCallIdentitySchema, revoke_token: ComputerUseAuthorizationSchema }),
					]),
				},
			},
		},
	},
	responses: {
		200: {
			description: "任务确认计划或获准调用的短时规划授权",
			content: {
				"application/json": {
					schema: z.object({
						data: z.union([
							z.object({ confirm_token: z.string(), expires_at: z.string() }),
							z.object({ token: ComputerUseAuthorizationSchema, expires_at: z.string() }),
							z.object({ accepted: z.literal(true) }),
						]),
					}),
				},
			},
		},
		...errors,
	},
});

const computerUse = defineRoute({
	access: { kind: "member" },
	method: "post",
	path: "/api/kit/sessions/{sessionId}/local-tools/computer-use/chat/completions",
	tags: ["kit"],
	request: {
		...request,
		body: {
			content: {
				"application/json": {
					schema: z.strictObject({
						call: ComputerUseCallIdentitySchema,
						authorization: ComputerUseAuthorizationSchema,
						completion,
					}),
				},
			},
		},
	},
	responses: {
		200: { description: "本次桌面操作的规划模型事件流", content: { "text/event-stream": { schema: z.string() } } },
		...errors,
	},
});

@Controller()
export class LocalToolsController {
	constructor(@Inject(KitSessionService) private readonly sessions: KitSessionService) {}

	@KitRoute(authorization)
	async authorizeComputerUse(@KitInput() req: KitRequest<typeof authorization>) {
		const input = req.input;
		const subject = req.identity.subjectId;
		const sessionId = req.pathParam("sessionId");
		const data =
			"revoke_token" in input
				? this.sessions.revokeComputerUse(subject, sessionId, input.call, input.revoke_token)
				: await this.sessions.authorizeComputerUse(subject, sessionId, input.call, input.task, input);
		req.setHeader("Cache-Control", "no-store");
		return req.json({ data }, 200);
	}

	@KitRoute(computerUse)
	computerUse(@KitInput() req: KitRequest<typeof computerUse>): Promise<Response> {
		return this.sessions.computerUse(
			req.identity.subjectId,
			req.pathParam("sessionId"),
			req.input.call,
			req.input.authorization,
			req.input.completion,
			req.signal,
		);
	}

	/** 读取本人可使用会话的本地工具与待办。 */
	@KitRoute(list)
	async listLocalTools(@KitInput() req: KitRequest<typeof list>) {
		const data = await this.sessions.localTools(req.identity.subjectId, req.pathParam("sessionId"));
		return req.json({ data }, 200);
	}

	/** 按原请求事件、调用和线程身份回填一次本地执行结果。 */
	@KitRoute(output)
	async submitLocalToolOutput(@KitInput() req: KitRequest<typeof output>) {
		const data = await this.sessions.submitLocalToolOutput(
			req.identity.subjectId,
			req.pathParam("sessionId"),
			req.input,
		);
		return req.json({ data }, 202);
	}
}
