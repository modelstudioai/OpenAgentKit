import { z } from "zod";

const label = z
	.string()
	.trim()
	.min(1)
	.max(120)
	.regex(/^[^\p{C}\u2028\u2029]+$/u);
const sendSelf = z.strictObject({
	action: z.literal("send_dingtalk_self"),
	recipient: label,
	message: z
		.string()
		.trim()
		.min(1)
		.max(1000)
		.regex(/^[^\p{C}\u2028\u2029]+$/u),
});
const sendHangzhouWeather = z.strictObject({
	action: z.literal("send_hangzhou_weather_dingtalk_self"),
	recipient: label,
	verify_only: z.literal(true).optional(),
});

/** 写操作的参数在批准前冻结，不接受规划模型返回的动作或收件人。 */
export const ComputerUseTaskSchema = z.strictObject({
	text: z.string().trim().min(1).max(2000),
	action: z.discriminatedUnion("action", [sendSelf, sendHangzhouWeather]).optional(),
});
export type ComputerUseTask = z.infer<typeof ComputerUseTaskSchema>;

export function computerUseTaskParameters(): Record<string, unknown> {
	const { $schema, ...parameters } = z.toJSONSchema(ComputerUseTaskSchema, { target: "draft-7" });
	return parameters;
}

export const ComputerUseCallIdentitySchema = z.strictObject({
	request_event_id: z.string().min(1),
	call_id: z.string().min(1),
	session_thread_id: z.string().min(1).optional(),
});
export type ComputerUseCallIdentity = z.infer<typeof ComputerUseCallIdentitySchema>;

export const ComputerUseAuthorizationSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const ComputerUseRecipientProofSchema = z.string().regex(/^filter\/conv\/[A-Za-z0-9_+=/:-]{1,256}$/);
