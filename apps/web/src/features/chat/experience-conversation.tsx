import type { UseChatResult } from "@openagentkit/sdk/chat/hooks";
import type { AgentSummary } from "@openagentkit/sdk/protocol";
import { Chat, EmptyState, MessageListSkeleton, Prompts, ToolApprovalGroup } from "@openagentpack/kit-chat-ui";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import type { HostCapabilities } from "../../lib/host.ts";
import { ExperienceSender } from "./experience-sender.tsx";

interface ConversationProps {
	chat: UseChatResult;
	agent: AgentSummary | null;
	sessionId: string | null;
	sessionLoading: boolean;
	readOnly: boolean;
	historyOnly: boolean;
	delivering: boolean;
	draftScope: number;
	sender: Omit<ComponentProps<typeof ExperienceSender>, "onStop">;
	onError: (error: unknown) => void;
	onArtifactOpen: (id: string, contentType?: string) => void;
	onArtifactDownload: (id: string) => void;
	copyText: HostCapabilities["copyText"];
}

function ConversationEmpty({
	agent,
	sessionLoading,
	readOnly,
	sender,
}: Pick<ConversationProps, "agent" | "sessionLoading" | "readOnly" | "sender">) {
	const { t } = useTranslation("chat");
	if (sessionLoading) return <MessageListSkeleton />;
	if (!agent) return <EmptyState title={t("access.emptyHistory")} />;
	/* 开场示例（去重）：没有示例时不展示「选择下面任一示例…」的引导文案。 */
	const suggestedPrompts = [...new Set(agent.suggested_prompts)];
	return (
		<div className="flex min-w-0 flex-1 items-center justify-center py-6">
			<div className="w-full min-w-0">
				<EmptyState
					title={agent.opening_remarks ?? t("emptyChat.chatWith", { name: agent.display_name })}
					hint={readOnly || suggestedPrompts.length === 0 ? undefined : t("emptyChat.hint")}
				/>
				{!readOnly && (
					<Prompts
						className="w-full"
						wrap
						items={suggestedPrompts.map((prompt) => ({
							key: prompt,
							label: prompt,
							disabled: sender.disabled || sender.processing,
						}))}
						onItemClick={({ data }) => void sender.onSend(data.key)}
						classNames={{ list: "justify-center" }}
					/>
				)}
			</div>
		</div>
	);
}

export function ExperienceConversation({
	chat,
	agent,
	sessionId,
	sessionLoading,
	readOnly,
	historyOnly,
	delivering,
	draftScope,
	sender,
	onError,
	onArtifactOpen,
	onArtifactDownload,
	copyText,
}: ConversationProps) {
	const { t } = useTranslation("chat");
	const stop = () => chat.stop().catch(onError);
	return (
		<Chat
			variant="workspace"
			messages={chat.messages}
			multiAgent={chat.multiAgent}
			turnRunning={chat.turnRunning}
			sending={delivering}
			anchorRail
			skills={sender.skills}
			onStop={readOnly ? undefined : stop}
			approvals={
				!readOnly && chat.approvals.length > 0 ? (
					<ToolApprovalGroup
						approvals={chat.approvals}
						onDecision={async (decision) => {
							try {
								await chat.submitApproval(decision);
							} catch (error) {
								onError(error);
								throw error;
							}
						}}
						onRefresh={chat.refreshApprovals}
						onStop={() => void stop()}
					/>
				) : null
			}
			scrollKey={sessionId}
			onArtifactOpen={onArtifactOpen}
			onArtifactDownload={onArtifactDownload}
			onCopy={async (text) => {
				if (!(await copyText?.(text))) throw new Error(t("errors.copyFailed"));
			}}
			sender={
				readOnly ? (
					<p
						role="status"
						className="px-4 py-3 text-center text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]"
					>
						{t(historyOnly ? "access.historyOnly" : "access.readOnly")}
					</p>
				) : (
					<ExperienceSender key={draftScope} {...sender} onStop={() => void stop()} />
				)
			}
			empty={<ConversationEmpty agent={agent} sessionLoading={sessionLoading} readOnly={readOnly} sender={sender} />}
		/>
	);
}
