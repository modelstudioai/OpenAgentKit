import { z } from "zod";

const chunk = z
	.string()
	.min(1)
	.max(500000)
	.regex(/^[a-zA-Z0-9+/]+={0,2}$/);
const part = z.union([
	z.object({ type: z.literal("text"), text: z.string().max(64000) }),
	z.object({
		type: z.literal("image_url"),
		image_url: z.object({
			url: z
				.string()
				.max(500032)
				.regex(/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/),
		}),
	}),
]);
const channel = z.string().uuid();
// 语音通道内的控制代次。只用于关联音频与迟到的工具回调，不携带窗口、任务或会话身份。
const contextId = z.number().int().positive().optional();
export const SkydiveInputSchema = z.discriminatedUnion("op", [
	// 桌面宿主已开始共享。这里只同步协作状态，不传窗口标识、画面或桌面操作权限。
	// 新客户端在收到通道并确认仍在共享后，用首次 share_renew 启用引导。
	z.object({ op: z.literal("share_open"), defer_activation: z.boolean().optional() }),
	z.object({ op: z.literal("share_renew"), channel }),
	z.object({ op: z.literal("share_close"), channel }),
	z.object({
		op: z.literal("infer"),
		messages: z
			.array(
				z.object({
					role: z.enum(["user", "assistant", "system"]),
					content: z.union([z.string().max(64000), z.array(part).max(20)]),
				}),
			)
			.min(1)
			.max(256),
		enable_thinking: z.boolean(),
	}),
	z.object({ op: z.literal("open"), screen_only: z.boolean().optional(), defer_activation: z.boolean().optional() }),
	z.object({ op: z.literal("close"), channel }),
	z.object({
		op: z.literal("exchange"),
		channel,
		context_id: contextId,
		audio: chunk.optional(),
		image: chunk.optional(),
		results: z
			.array(z.object({ id: z.string().min(1).max(256), text: z.string().max(4096) }))
			.max(8)
			.optional(),
	}),
]);
export type SkydiveInput = z.infer<typeof SkydiveInputSchema>;
export const SkydiveResultSchema = z.object({
	channel: channel.optional(),
	choice: z
		.object({ finish_reason: z.string().nullable().optional(), message: z.object({ content: z.string() }) })
		.optional(),
	events: z
		.array(
			z.object({
				type: z.enum(["audio", "interrupt", "tool", "text"]),
				value: z.string(),
				id: z.string().optional(),
				name: z.string().optional(),
				context_id: contextId,
			}),
		)
		.optional(),
});
export type SkydiveResult = z.infer<typeof SkydiveResultSchema>;
