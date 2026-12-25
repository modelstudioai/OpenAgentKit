<script setup lang="ts">
import { useIsMobile } from "@openagentkit/sdk/hooks-vue";
import { mcpInputMarkerRanges, skillInputTokens } from "@openagentkit/sdk/protocol";
import {
	type AttachmentItem,
	Attachments,
	Sender,
	SenderHeader,
	type SenderMcpServer,
	type SenderSelection,
	SkillGlyph,
	Suggestion,
} from "@openagentpack/kit-chat-ui-vue";
import { computed, h, ref, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import ExperienceAddMenu from "./experience-add-menu.vue";

const props = defineProps<{
	items: AttachmentItem[];
	skills?: { name: string; description?: string }[];
	/** 当前 Agent 可用的 MCP 服务；"/" 候选里选中插 `@name ` 意图标记，保留在正文提示模型（ADR-0016）。 */
	mcpServers?: SenderMcpServer[];
	turnRunning: boolean;
	sending: boolean;
	canSend: boolean;
	disabled: boolean;
	processing: boolean;
	/** 会话切换时重置选区，草稿由页面管理。 */
	resetKey: number;
	onDrop: (files: File[]) => void | Promise<void>;
	onPickFile?: (accept?: string) => void;
	onRemove: (fileId: string) => void;
	onSend: (text: string, skills?: string[]) => void;
	onStop: () => void;
}>();
const { t } = useTranslation("chat");
const compactPlaceholder = useIsMobile(1024);

const value = defineModel<string>("value", { required: true });
const selection = ref<SenderSelection>({ start: 0, end: 0 });
watch(
	() => props.resetKey,
	() => {
		selection.value = { start: 0, end: 0 };
	},
);
const senderRef = ref<{
	replaceRange: (start: number, end: number, text: string) => void;
} | null>(null);
const skillNames = computed(() => props.skills?.map((skill) => skill.name) ?? []);
const mcpNames = computed(() => props.mcpServers?.map((server) => server.name) ?? []);
/** MCP 候选项图标：扳手（与 Sender chip / 添加菜单的 MCP icon 同形）。 */
const WrenchIcon = () =>
	h(
		"svg",
		{
			"aria-hidden": "true",
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			class: "size-4 shrink-0 text-[var(--kit-accent)]",
		},
		[
			h("path", {
				"stroke-linecap": "round",
				"stroke-linejoin": "round",
				d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
			}),
		],
	);
const skillItems = computed(() =>
	(props.skills ?? []).map((skill) => ({
		label: skill.name,
		value: skill.name,
		...(skill.description ? { description: skill.description } : {}),
		icon: h(SkillGlyph, { className: "size-4 shrink-0 text-[var(--kit-accent)]" }),
		data: "skill",
	})),
);
const mcpItems = computed(() =>
	(props.mcpServers ?? []).map((server) => ({
		label: server.name,
		value: server.name,
		...(server.description ? { description: server.description } : {}),
		icon: h(WrenchIcon),
		data: "mcp",
	})),
);
const suggestionItems = computed(() => [...skillItems.value, ...mcpItems.value]);
// 草稿里的 /name 标记清单：添加菜单技能行的选中态由它派生。
const draftSkills = computed(() => skillInputTokens(value.value, skillNames.value));

function toggleSkill(name: string) {
	if (draftSkills.value.includes(name)) {
		value.value = value.value.replace(`/${name} `, "");
	} else {
		const separator = /\S$/.test(value.value) ? " " : "";
		senderRef.value?.replaceRange(value.value.length, value.value.length, `${separator}/${name} `);
	}
}

function pickFile(accept?: string) {
	if (props.disabled || props.items.some((item) => item.status === "uploading")) return;
	props.onPickFile?.(accept);
}

function chooseMarker(item: { value: string; data?: unknown }, context?: { start: number; end: number }) {
	if (!context) return;
	const end = value.value[context.end] === " " ? context.end + 1 : context.end;
	// 技能插 /name 标记、MCP 插 @name 意图标记（ADR-0016）。
	const prefix = item.data === "skill" ? "/" : "@";
	senderRef.value?.replaceRange(context.start, end, `${prefix}${item.value} `);
}
</script>

<template>
	<!-- 与 React 同步，保留原编辑区、工具栏和停止入口，澄清时只收紧手机布局。 -->
	<div class="@container/composer max-md:peer-has-[form]/clarification:[&_form]:min-h-[var(--kit-sender-compact-height)]
		max-md:peer-has-[form]/clarification:[&_.kit-sender-main]:pt-1
		max-md:peer-has-[form]/clarification:[&_.kit-sender-toolbar]:pt-1
		max-md:peer-has-[form]/clarification:[&_.kit-sender-toolbar]:pb-2
		max-md:peer-has-[form]/clarification:[&_[aria-multiline]]:min-h-0!
		max-md:peer-has-[form]/clarification:[&_[aria-multiline]]:max-h-[calc(1lh+var(--kit-space-4))]!">
		<Suggestion
			block
			:items="suggestionItems"
			:value="value"
			:caret="selection.end"
			trigger="/"
			:filter="(item, query) => {
				const inserted = item.data === 'skill'
					? skillInputTokens(value, skillNames)
					: mcpInputMarkerRanges(value, mcpNames).map((marker) => marker.name);
				return item.value.toLowerCase().startsWith(query.toLowerCase()) && !inserted.includes(item.value);
			}"
			:on-select="(_value, item, context) => chooseMarker(item, context)"
		>
			<template #default="{ onKeyDown, inputProps }">
				<Sender
					ref="senderRef"
					variant="workspace"
					:auto-size="{ minRows: 2, maxRows: 6 }"
					:class-names="{
						prefix: 'flex-nowrap! [&>button:first-child]:shrink-0',
						input: items.length ? 'max-h-[min(calc(6lh+var(--kit-space-4)),calc(var(--kit-viewport-height,100dvh)/5))]!' : undefined,
					}"
					:value="value"
					:placeholder="compactPlaceholder ? t('sender.placeholderMobile') : undefined"
					:skills="props.skills"
					:mcp-servers="props.mcpServers"
					:loading="turnRunning"
					:submit-disabled="!canSend || sending || processing"
					:disabled="disabled"
					:input-props="inputProps"
					:on-key-down="onKeyDown"
					@update:value="(next) => (value = next)"
					@selection-change="(next) => (selection = next)"
					@submit="onSend"
					@cancel="onStop"
					@paste-file="onDrop"
				>
					<template #prefix>
						<ExperienceAddMenu
							:skills="props.skills ?? []"
							:mcp-servers="props.mcpServers ?? []"
							:draft-skills="draftSkills"
							:disabled="disabled || items.some((item) => item.status === 'uploading')"
							:on-toggle-skill="toggleSkill"
							:on-pick-file="() => pickFile()"
						/>
						<slot name="local-tools" />
					</template>
					<template #suffix="{ components }">
						<span v-if="sending" class="relative grid size-10 place-items-center rounded-full bg-[var(--kit-accent)] text-[var(--kit-accent-fg)] opacity-80">
							<span class="sr-only">{{ t("sender.sendingSr") }}</span>
							<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-5 motion-safe:animate-spin">
								<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" class="opacity-25" />
								<path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
							</svg>
						</span>
						<component :is="turnRunning ? components.LoadingButton : components.SendButton" v-else />
					</template>
					<template #header>
						<SenderHeader :open="items.length > 0" :title="t('sender.attachments')" :closable="false">
							<div class="flex flex-col gap-2">
								<Attachments
									:items="items"
									:disabled="disabled"
									overflow="scrollX"
									:on-pick="() => pickFile()"
									:on-select-files="onDrop"
									:on-remove="(item) => onRemove(item.uid)"
								/>
								<p v-if="items.length > 0" class="text-[length:var(--kit-text-meta)] text-[var(--kit-fg-muted)]">
									{{ t("sender.attachmentNote") }}
								</p>
							</div>
						</SenderHeader>
					</template>
				</Sender>
			</template>
		</Suggestion>
	</div>
</template>
