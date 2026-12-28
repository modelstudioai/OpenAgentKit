import { z } from "zod";

const eventId = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
export const InboxSchema = z.object({
	items: z.array(
		z.object({
			event_id: eventId,
			version: z.number().int().nonnegative(),
			seq: z.number().int(),
			text: z.string(),
			editable: z.boolean(),
		}),
	),
});
export type Inbox = z.infer<typeof InboxSchema>;
export const InboxActionSchema = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("edit"),
		event_id: eventId,
		expected_version: z.number().int().nonnegative(),
		text: z.string().trim().min(1).max(32000),
	}),
	z.object({
		action: z.literal("steer"),
		event_id: eventId,
		expected_turn_id: z.string().trim().min(1).max(512).optional(),
		expected_turn_boundary: z.string().trim().min(1).max(512).nullable().optional(),
		expected_turn_input_id: z.string().trim().min(1).max(512).optional(),
	}),
	z.object({ action: z.literal("withdraw"), event_id: eventId }),
]);
export type InboxAction = z.infer<typeof InboxActionSchema>;

export const InboxUpdateResponseSchema = z.object({
	accepted: z.boolean(),
	/** 已受理转引导，但尚未核实归属轮次。只回读会话，不重发。 */
	turn_unconfirmed: z.boolean().optional(),
});
export type InboxUpdateResponse = z.infer<typeof InboxUpdateResponseSchema>;
