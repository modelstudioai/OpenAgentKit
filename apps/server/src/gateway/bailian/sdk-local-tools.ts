import { KitError } from "@openagentkit/sdk/protocol";
import { ApiError, getSession, type ProjectRuntimeContext, sendRemoteSessionEvents } from "@openagentpack/sdk";
import { withSendRejection } from "../shared/send-error.ts";
import type { GatewayLocalTools, ProviderGateway } from "../types.ts";
import { verifiedKitSession } from "./sdk-write-protection.ts";
import { verifiedDeviceSession } from "./sdk-device-session.ts";

const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

async function snapshot(context: ProjectRuntimeContext, raw: unknown): Promise<GatewayLocalTools> {
	if (!record(raw) || typeof raw.status !== "string") throw new KitError("provider_error", "会话状态无效");
	// 会话只认发布时的完整入口。快照未展开、旧版本或自定义同名工具都不影响普通聊天。
	const current = await verifiedKitSession(context, raw);
	const reason = record(raw.stop_reason) ? raw.stop_reason : undefined;
	const pending = reason?.pending_function_call_ids;
	return {
		status: raw.status,
		requiresAction: reason?.type === "requires_action",
		pendingIds: Array.isArray(pending) ? pending.filter((id): id is string => typeof id === "string" && !!id) : [],
		...current,
	};
}

export function createSdkLocalToolGateway(
	context: () => Promise<ProjectRuntimeContext>,
	secret: string,
): Pick<ProviderGateway, "getLocalTools" | "sendFunctionOutput"> {
	return {
		async getLocalTools(id) {
			try {
				const ctx = await context();
				const detail = await getSession(ctx, id);
				if (detail.id !== id) throw new KitError("provider_error", "工具快照与会话不匹配");
				const state = await snapshot(ctx, detail.attributes);
				if (await verifiedDeviceSession(ctx, detail.attributes)) state.deviceAgent = true;
				if (secret && JSON.stringify(state).includes(secret))
					throw new KitError("provider_error", "会话工具快照包含敏感内容");
				return state;
			} catch (error) {
				if (error instanceof KitError) throw error;
				if (ApiError.isNotFound(error)) throw new KitError("not_found", "会话不存在");
				throw new KitError("provider_error", "无法核验会话的本地工具状态");
			}
		},
		async sendFunctionOutput(id, { call_id, session_thread_id, is_error, output }) {
			const result = await withSendRejection(async () =>
				sendRemoteSessionEvents(
					await context(),
					id,
					[
						{
							type: "function_call_output",
							role: "tool",
							is_error,
							...(session_thread_id ? { session_thread_id } : {}),
							content: [{ type: "data", data: { call_id, output } }],
						},
					],
					{ provider: "bailian" },
				),
			);
			return { event_ids: result.event_ids ?? [] };
		},
	};
}
