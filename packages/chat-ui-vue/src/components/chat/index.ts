import type { ChatMultiAgent } from "@openagentkit/sdk/chat";
import type { ChatMessage } from "@openagentkit/sdk/messages";
import { skillInputTokens } from "@openagentkit/sdk/protocol";
import { computed, defineComponent, h, type PropType, ref } from "vue";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { MessageList, workspacePadding } from "../message-list/index.ts";
import type { ToolWaits } from "../process/execution-group/compact.ts";
import { Sender, type SenderSelection } from "../sender/index.ts";
import { Suggestion, type SuggestionItem } from "../suggestion/index.ts";
import chatStrings, { type ChatStrings } from "./strings.ts";

export { type ChatStrings, chatStrings };

/** 对话组合：消息列表负责滚动，Sender 负责输入（H5 同包）。 */
export const Chat = defineComponent({
	name: "Chat",
	props: {
		messages: { type: Array as () => ChatMessage[], required: true },
		variant: { type: String as () => "default" | "workspace", default: "default" },
		processDisplay: { type: String as () => "detailed" | "compact", default: "detailed" },
		toolWaits: { type: Map as PropType<ToolWaits>, default: undefined },
		turnRunning: { type: Boolean, default: false },
		sending: { type: Boolean, default: false },
		canSend: { type: Boolean, default: true },
		composerDisabled: { type: Boolean, default: false },
		onSend: {
			type: Function as PropType<(text: string, skills?: string[]) => void | Promise<void>>,
			default: undefined,
		},
		onStop: { type: Function as PropType<() => void | Promise<void>>, default: undefined },
		onCopy: { type: Function as PropType<(text: string) => void | Promise<void>>, default: undefined },
		onArtifactOpen: { type: Function as PropType<(fileId: string, contentType?: string) => void>, default: undefined },
		onArtifactDownload: { type: Function as PropType<(fileId: string) => void>, default: undefined },
		scrollKey: { type: [String, null] as unknown as () => string | null, default: null },
		anchorRail: { type: Boolean, default: false },
		virtualize: { type: Boolean, default: true },
		skills: { type: Array as () => Array<{ name: string; description?: string }>, default: undefined },
		/** 当前会话可识别 MCP 服务；透传 Sender（@ 标记投影）与 MessageList（用户气泡 @name chip 还原）。 */
		mcpServers: { type: Array as () => Array<{ name: string; description?: string }>, default: undefined },
		multiAgent: { type: Object as () => ChatMultiAgent, default: undefined },
		strings: { type: Object as () => Partial<ChatStrings>, default: undefined },
	},
	setup(props, { slots }) {
		const strings = computed(() => resolveStrings(chatStrings, useKitLocale(), props.strings));
		const draft = ref("");
		const selection = ref<SenderSelection>({ start: 0, end: 0 });
		const senderRef = ref<{ replaceRange: (start: number, end: number, text: string) => void } | null>(null);
		const skillNames = computed(() => props.skills?.map((skill) => skill.name) ?? []);
		const mcpNames = computed(() => props.mcpServers?.map((server) => server.name) ?? []);
		const skillItems = computed<SuggestionItem[]>(() =>
			(props.skills ?? []).map((skill) => ({ label: skill.name, value: skill.name, description: skill.description })),
		);
		// 助手消息已自带进度提示，列表仅在收到首帧之前占位。
		const awaitingFirstFrame = computed(
			() =>
				(props.turnRunning || props.sending) &&
				!props.messages.some((m) => m.role === "assistant" && (m.status === "streaming" || m.status === "pending")),
		);
		const contentWidth = computed(() =>
			props.variant === "workspace" ? "mx-auto w-full max-w-[var(--kit-chat-width)]" : "",
		);
		const horizontalPad = computed(() => (props.variant === "workspace" ? workspacePadding(props.anchorRail) : "px-3"));
		const senderPad = computed(() =>
			props.variant === "workspace"
				? `pt-2 ${horizontalPad.value} md:pb-[max(var(--kit-space-6),env(safe-area-inset-bottom))]`
				: `${horizontalPad.value} border-t border-[var(--kit-border-subtle)] pt-3`,
		);
		const submit = (text: string, derived?: string[]) => {
			void Promise.resolve(props.onSend?.(text.trim(), derived)).then(
				() => {
					if (draft.value === text) draft.value = "";
				},
				() => undefined,
			);
		};

		// 只在会话外沿裁掉输入框光晕，保留向上展开的建议菜单，避免页面多出纵向滚动条。
		return () =>
			h("div", { class: "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-clip" }, [
				h(
					MessageList,
					{
						messages: props.messages,
						variant: props.variant,
						onCopy: props.onCopy,
						onArtifactOpen: props.onArtifactOpen,
						onArtifactDownload: props.onArtifactDownload,
						scrollKey: props.scrollKey,
						pending: awaitingFirstFrame.value && !slots.approvals,
						pendingLabel: props.sending && !props.turnRunning ? strings.value.sending : undefined,
						anchorRail: props.anchorRail,
						virtualize: props.virtualize,
						skills: skillNames.value,
						mcpServers: mcpNames.value,
						multiAgent: props.multiAgent,
						processDisplay: props.processDisplay,
						toolWaits: props.toolWaits,
					},
					{
						empty: slots.empty,
						approvals: slots.approvals,
						attachment: slots.attachment,
						artifact: slots.artifact,
						"sub-agent": slots["sub-agent"],
						process: slots.process,
					},
				),
				h(
					"div",
					{
						class: `shrink-0 overflow-x-clip pb-[max(var(--kit-space-3),env(safe-area-inset-bottom))] ${senderPad.value}`,
					},
					[
						h("div", { class: contentWidth.value }, [
							slots.sender
								? slots.sender()
								: h(
										Suggestion,
										{
											block: true,
											items: skillItems.value,
											value: draft.value,
											caret: selection.value.end,
											trigger: props.skills?.length ? "/" : undefined,
											filter: (item: SuggestionItem, query: string) => {
												const inserted = skillInputTokens(draft.value, skillNames.value);
												return (
													item.value.toLowerCase().startsWith(query.toLowerCase()) && !inserted.includes(item.value)
												);
											},
											onSelect: (
												_value: string,
												item: SuggestionItem,
												context: { start: number; end: number } | undefined,
											) => {
												if (!context) return;
												const end = draft.value[context.end] === " " ? context.end + 1 : context.end;
												senderRef.value?.replaceRange(context.start, end, `/${item.value} `);
											},
										},
										{
											default: ({
												onKeyDown,
												inputProps,
											}: {
												onKeyDown: (event: KeyboardEvent) => void;
												inputProps: Record<string, unknown>;
											}) =>
												h(Sender, {
													ref: senderRef,
													variant: props.variant,
													value: draft.value,
													"onUpdate:value": (next: string) => {
														draft.value = next;
													},
													onSelectionChange: (next: SenderSelection) => {
														selection.value = next;
													},
													loading: props.turnRunning,
													disabled: props.composerDisabled,
													submitDisabled: !props.canSend,
													skills: props.skills,
													mcpServers: props.mcpServers,
													inputProps,
													onKeyDown,
													onSubmit: submit,
													onCancel: () => void props.onStop?.(),
												}),
										},
									),
						]),
					],
				),
			]);
	},
});
