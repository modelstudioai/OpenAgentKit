import { type InboxAction, InboxSchema, KitError } from "@openagentkit/sdk/protocol";
import { z } from "zod";
import type { BailianCredentials } from "../../config.ts";
import { GatewaySendRejectedError, isRejectedStatus } from "../shared/send-error.ts";
import type { GatewaySendInput } from "../types.ts";
import { workspaceBaseUrl } from "./bailian-rest.ts";

// 百炼 REST 返回 data[].id，SDK 的受理回执使用 event_ids。只认本次发送的唯一用户事件。
const receiptId = z.string().trim().min(1);
const deliveryReceipt = z.union([
	z
		.object({
			data: z.tuple([z.object({ id: receiptId, role: z.literal("user"), type: z.literal("message") })]),
			event_ids: z.undefined().optional(),
		})
		.transform(({ data }) => ({ event_ids: [data[0].id] })),
	z
		.object({ event_ids: z.array(receiptId).length(1), data: z.undefined().optional() })
		.transform(({ event_ids }) => ({ event_ids })),
]);

const waiting = z.object({
	items: z.array(
		z.object({
			event_id: z.string(),
			version: z.number(),
			seq: z.number(),
			status: z.literal("pending"),
			delivery: z.literal("next_turn"),
			content: z.array(
				z.object({
					type: z.string(),
					text: z.string().optional(),
					file_id: z.string().optional(),
					filename: z.string().optional(),
					image_url: z.string().optional(),
					video_url: z.string().optional(),
					data: z.record(z.string(), z.unknown()).optional(),
				}),
			),
		}),
	),
});
function checkResponse(res: Response, path: string) {
	if (path === "/events" && isRejectedStatus(res.status)) throw new GatewaySendRejectedError(res.status);
	if (res.status === 409) throw new KitError("conflict", "消息已变化，请刷新等待队列");
	if (res.status === 404) throw new KitError("not_found", "会话或等待消息不存在");
	if (!res.ok) throw unavailable();
}
function editable(content: z.infer<typeof waiting>["items"][number]["content"]) {
	return (
		content.filter((c) => c.type === "text").length === 1 &&
		content.every((c) => ["text", "file", "image", "video", "data"].includes(c.type))
	);
}
const unavailable = () => new KitError("provider_error", "等待消息结果未确认，请刷新会话核对");
export function createInbox(credentials: BailianCredentials) {
	async function call(id: string, path: string, method = "GET", body?: unknown) {
		const url = workspaceBaseUrl(credentials) + "/sessions/" + encodeURIComponent(id) + path;
		try {
			const res = await fetch(url, {
				method,
				redirect: "error",
				signal: AbortSignal.timeout(15000),
				headers: { authorization: "Bearer " + credentials.apiKey, "content-type": "application/json" },
				...(body !== undefined ? { body: JSON.stringify(body) } : {}),
			});
			checkResponse(res, path);
			const raw = await res.text();
			if (credentials.apiKey && raw.includes(credentials.apiKey)) throw unavailable();
			return JSON.parse(raw) as unknown;
		} catch (error) {
			if (error instanceof KitError) throw error;
			throw unavailable();
		}
	}
	async function list(id: string) {
		const result = waiting.safeParse(await call(id, "/inbox"));
		if (!result.success) throw unavailable();
		return result.data.items;
	}
	async function inbox(id: string) {
		const parsed = InboxSchema.safeParse({
			items: (await list(id))
				.map(({ event_id, seq, version, content }) => ({
					event_id,
					seq,
					version,
					text: content
						.filter((c) => c.type === "text")
						.map((c) => c.text)
						.join("\n"),
					editable: editable(content),
				}))
				.sort((a, b) => a.seq - b.seq),
		});
		if (!parsed.success) throw unavailable();
		return parsed.data;
	}
	return {
		inbox,
		async updateInbox(id: string, a: InboxAction, authorize?: () => Promise<void>) {
			const path = "/inbox/events/" + encodeURIComponent(a.event_id);
			if (a.action === "withdraw") {
				await call(id, path, "DELETE");
				return;
			}
			let content: z.infer<typeof waiting>["items"][number]["content"] | undefined;
			if (a.action === "edit") {
				const item = (await list(id)).find((i) => i.event_id === a.event_id);
				if (item?.version !== a.expected_version || !editable(item.content))
					throw new KitError("conflict", "原消息已变化，请核对后再编辑");
				content = item.content.map((block) => (block.type === "text" ? { type: "text", text: a.text } : block));
				// 查询原始附件期间，成员可能已失去访问权。
				await authorize?.();
			}
			const result = await (a.action === "steer"
				? call(id, path + "/steer", "POST")
				: call(id, path, "POST", { expected_version: a.expected_version, content }));
			if (!z.object({ event_id: z.literal(a.event_id) }).safeParse(result).success) throw unavailable();
		},
		async deliver(id: string, input: GatewaySendInput) {
			const result = await call(id, "/events", "POST", {
				delivery: input.delivery,
				input: [
					{
						role: "user",
						type: "message",
						content: [{ type: "text", text: input.text }],
						metadata: { kit_delivery: input.delivery, client_message_id: input.clientMessageId },
					},
				],
			});
			const parsed = deliveryReceipt.safeParse(result);
			if (!parsed.success) throw unavailable();
			return parsed.data;
		},
	};
}
