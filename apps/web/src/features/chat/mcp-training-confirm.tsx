import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { KitError, type McpTrainingPlan, McpTrainingPlanSchema } from "@openagentkit/sdk/protocol";
import { useKitClient } from "@openagentkit/sdk/providers/kit/react";
import { ConfirmDialog } from "@openagentpack/kit-chat-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

type Plan = McpTrainingPlan;
type Pending = { resolve: (value: boolean) => void };

/** 令牌和确认弹窗留在可信宿主，面板只接收用户取消或作业回执。 */
export function useMcpTrainingConfirmation(sessionId: string, callId: string) {
	const client = useKitClient();
	const { t } = useTranslation("chat");
	const [plan, setPlan] = useState<Plan>();
	const pending = useRef<Pending>(undefined);
	const processing = useRef(false);
	const settle = (confirmed: boolean) => pending.current?.resolve(confirmed);
	useEffect(() => () => pending.current?.resolve(false), []);

	const submit = useCallback(
		async (draft: Record<string, unknown> | undefined, signal: AbortSignal): Promise<CallToolResult> => {
			if (processing.current) throw new KitError("conflict", "训练确认已在处理");
			processing.current = true;
			try {
				const reply = await client.callMcpAppTool(
					sessionId,
					callId,
					{ name: "training_plan", arguments: draft },
					signal,
				);
				const received = McpTrainingPlanSchema.parse(reply.structuredContent);
				signal.throwIfAborted();
				const confirmed = await new Promise<boolean>((resolve) => {
					const abort = () => done(false);
					const done = (value: boolean) => {
						signal.removeEventListener("abort", abort);
						resolve(value);
					};
					pending.current = { resolve: done };
					signal.addEventListener("abort", abort, { once: true });
					if (signal.aborted) done(false);
					else setPlan(received);
				});
				pending.current = undefined;
				setPlan(undefined);
				if (!confirmed || signal.aborted) return { content: [], structuredContent: { cancelled: true } };
				const result = await client.callMcpAppTool(
					sessionId,
					callId,
					{
						name: "training_commit",
						arguments: { planId: received.planId, confirmToken: received.confirmToken },
					},
					signal,
				);
				return { content: [], structuredContent: result.structuredContent };
			} finally {
				processing.current = false;
			}
		},
		[callId, client, sessionId],
	);

	return {
		submit,
		confirmation: plan ? (
			<ConfirmDialog
				title={t(plan.demo ? "mcpApp.trainingTestTitle" : "mcpApp.trainingTitle")}
				body={`${t("mcpApp.trainingBilling", { workspace: plan.workspaceId })}\n${plan.demo ? t("mcpApp.trainingCancel") + "\n" : ""}\n${JSON.stringify(plan.payload, null, 2)}`}
				confirmLabel={t(plan.demo ? "mcpApp.trainingTestConfirm" : "mcpApp.trainingConfirm")}
				onConfirm={() => settle(true)}
				onCancel={() => settle(false)}
			/>
		) : null,
	};
}
