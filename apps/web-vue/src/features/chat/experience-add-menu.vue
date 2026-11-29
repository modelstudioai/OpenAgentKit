<script setup lang="ts">
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
	type SenderMcpServer,
	type SenderSkill,
} from "@openagentpack/kit-chat-ui-vue";
import { h, ref } from "vue";
import { useTranslation } from "../../i18n/index.ts";

const props = defineProps<{
	skills: SenderSkill[];
	mcpServers: SenderMcpServer[];
	draftSkills: string[];
	disabled?: boolean;
	onToggleSkill: (name: string) => void;
	onPickFile: () => void;
}>();
const { t } = useTranslation("chat");

// 菜单条目 16px 图标与业务仓 solution-add-menu 同形（设计稿 53-6699 矢量折算）。
const PlusIcon = () =>
	h(
		"svg",
		{
			width: 16,
			height: 16,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
		},
		[h("path", { d: "M12 5v14M5 12h14" })],
	);

const PaperclipIcon = () =>
	h(
		"svg",
		{
			width: 16,
			height: 16,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
		},
		[
			h("path", {
				d: "M21.4 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.2-9.19a4 4 0 0 1 5.65 5.66L9.4 17.4a2 2 0 0 1-2.83-2.83l8.49-8.48",
			}),
		],
	);

const PuzzleIcon = () =>
	h(
		"svg",
		{
			width: 16,
			height: 16,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.5",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
		},
		[
			h("path", {
				d: "M16.5 9.4 7.55 4.24M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96 12 12.01l8.73-5.05M12 22.08V12",
			}),
		],
	);

const WrenchIcon = () =>
	h(
		"svg",
		{
			width: 16,
			height: 16,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.65",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
		},
		[
			h("path", {
				d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
			}),
		],
	);

const SettingsIcon = () =>
	h(
		"svg",
		{
			width: 16,
			height: 16,
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "1.65",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
		},
		[
			h("circle", { cx: "12", cy: "12", r: "3" }),
			h("path", {
				d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
			}),
		],
	);

// 触发钮：32×32 圆图标钮（composer 批次拍板「不做组件」，组合层复用同一 class 串）。
const ROUND_BTN =
	"grid size-8 cursor-pointer place-items-center rounded-full border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";

interface TipState {
	name: string;
	description: string;
	left: number;
	top: number;
}
const tip = ref<TipState | null>(null);

/** 计算条目 tooltip 的定位：描述截断（scrollWidth 超出 client 区）才返回坐标，未截断或
 * 无描述由调用方先行短路。气泡挂在条目右侧、垂直居中于条目；右侧放不下时往左收进视口安全区。 */
function tipAnchor(item: HTMLElement, desc: HTMLElement) {
	if (desc.scrollWidth <= desc.clientWidth) return null;
	const rect = item.getBoundingClientRect();
	const top = Math.min(Math.max(rect.top + rect.height / 2, 110), window.innerHeight - 110);
	return { left: Math.min(rect.right + 12, window.innerWidth - 8), top };
}

function enterRow(event: MouseEvent, name: string, description?: string) {
	if (!description) return;
	const item = event.currentTarget as HTMLElement;
	const desc = item.querySelector<HTMLElement>("[data-tip-desc]");
	if (!desc) return;
	const anchor = tipAnchor(item, desc);
	tip.value = anchor ? { name, description, ...anchor } : null;
}
</script>

<template>
	<Menu>
		<MenuTrigger as-child>
			<button type="button" :aria-label="t('sender.addMenu')" :disabled="disabled" :class="ROUND_BTN">
				<PlusIcon />
			</button>
		</MenuTrigger>
		<!-- Sender「+」添加菜单（设计稿 53-6699，与业务仓 solution-add-menu 同构）：添加文件/
		     技能/MCP 二级；技能行选中态由草稿 /name 标记派生，MCP 行为展示行不关菜单，插入
		     走「/」候选的 @ 意图标记。触发项始终可点不灰显，空数据开空面板。 -->
		<MenuContent side="top" class="w-60" @close-auto-focus="(event: Event) => event.preventDefault()">
			<MenuItem @select="props.onPickFile()">
				<template #icon><PaperclipIcon /></template>
				{{ t("sender.addFile") }}
			</MenuItem>
			<MenuSeparator dashed />
			<MenuSub>
				<MenuSubTrigger>
					<template #icon><PuzzleIcon /></template>
					{{ t("sender.skills") }}
				</MenuSubTrigger>
				<MenuSubContent class="w-[300px]">
					<div
						v-if="props.skills.length > 0"
						class="flex max-h-[173px] flex-col gap-0.5 overflow-y-auto overscroll-contain"
						@scroll="tip = null"
					>
						<MenuItem
							v-for="skill in props.skills"
							:key="skill.name"
							:active="props.draftSkills.includes(skill.name)"
							@select="props.onToggleSkill(skill.name)"
							@mouseenter="(event: MouseEvent) => enterRow(event, skill.name, skill.description)"
							@mouseleave="tip = null"
						>
							<template #icon><PuzzleIcon /></template>
							<span class="min-w-0 truncate">{{ skill.name }}</span>
							<span
								v-if="skill.description"
								data-tip-desc
								class="min-w-0 flex-1 truncate text-[var(--kit-fg-muted)]"
								>{{ skill.description }}</span
							>
						</MenuItem>
					</div>
					<div
						v-else
						class="py-4 text-center text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]"
					>
						{{ t("sender.noSkills") }}
					</div>
					<MenuSeparator dashed />
					<MenuItem>
						<!-- 跳转技能管理页（页面未建，通道就绪后接） -->
						<template #icon><SettingsIcon /></template>
						{{ t("sender.manageSkills") }}
					</MenuItem>
					<!-- tooltip 渲染点两个面板各挂一份：同一时刻只开一个二级面板，只有打开的面板
					     会渲染气泡；随面板卸载，不留孤儿气泡（面板关闭时条目直接 unmount，
					     mouseleave 不会触发）。Teleport 到 body，菜单 overflow-hidden 与滚动
					     容器裁不到；溢出才弹（「只在截断时提示」约定），色值取自设计稿截图。 -->
					<Teleport to="body">
						<div
							v-if="tip"
							:style="{
								position: 'fixed',
								left: `${tip.left}px`,
								top: `${tip.top}px`,
								transform: 'translateY(-50%)',
								zIndex: 10000,
								maxWidth: '320px',
								padding: '12px 16px 12px 20px',
								borderRadius: '10px',
								background: '#1f1f27',
								color: '#fff',
								boxShadow: '0 8px 24px rgb(0 0 0 / 25%)',
							}"
						>
							<span
								aria-hidden="true"
								:style="{
									position: 'absolute',
									left: '-5px',
									top: '50%',
									width: '10px',
									height: '10px',
									background: '#1f1f27',
									transform: 'translateY(-50%) rotate(45deg)',
								}"
							/>
							<div style="font-size: 13px; font-weight: 600; line-height: 22px">{{ tip.name }}</div>
							<div style="font-size: 13px; line-height: 22px; white-space: pre-wrap; word-break: break-word">
								{{ tip.description }}
							</div>
						</div>
					</Teleport>
				</MenuSubContent>
			</MenuSub>
			<MenuSub>
				<MenuSubTrigger>
					<template #icon><WrenchIcon /></template>
					{{ t("sender.mcp") }}
				</MenuSubTrigger>
				<MenuSubContent class="w-[300px]">
					<template v-if="props.mcpServers.length > 0">
						<MenuItem
							v-for="server in props.mcpServers"
							:key="server.name"
							@select="(event: Event) => event.preventDefault()"
							@mouseenter="(event: MouseEvent) => enterRow(event, server.name, server.description)"
							@mouseleave="tip = null"
						>
							<template #icon><WrenchIcon /></template>
							<span class="min-w-0 truncate">{{ server.name }}</span>
							<span
								v-if="server.description"
								data-tip-desc
								class="min-w-0 flex-1 truncate text-[var(--kit-fg-muted)]"
								>{{ server.description }}</span
							>
						</MenuItem>
					</template>
					<div
						v-else
						class="py-4 text-center text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]"
					>
						{{ t("sender.noMcp") }}
					</div>
					<MenuSeparator dashed />
					<MenuItem>
						<!-- 跳转 MCP 管理页（页面未建，通道就绪后接） -->
						<template #icon><SettingsIcon /></template>
						{{ t("sender.manageMcp") }}
					</MenuItem>
					<Teleport to="body">
						<div
							v-if="tip"
							:style="{
								position: 'fixed',
								left: `${tip.left}px`,
								top: `${tip.top}px`,
								transform: 'translateY(-50%)',
								zIndex: 10000,
								maxWidth: '320px',
								padding: '12px 16px 12px 20px',
								borderRadius: '10px',
								background: '#1f1f27',
								color: '#fff',
								boxShadow: '0 8px 24px rgb(0 0 0 / 25%)',
							}"
						>
							<span
								aria-hidden="true"
								:style="{
									position: 'absolute',
									left: '-5px',
									top: '50%',
									width: '10px',
									height: '10px',
									background: '#1f1f27',
									transform: 'translateY(-50%) rotate(45deg)',
								}"
							/>
							<div style="font-size: 13px; font-weight: 600; line-height: 22px">{{ tip.name }}</div>
							<div style="font-size: 13px; line-height: 22px; white-space: pre-wrap; word-break: break-word">
								{{ tip.description }}
							</div>
						</div>
					</Teleport>
				</MenuSubContent>
			</MenuSub>
		</MenuContent>
	</Menu>
</template>
