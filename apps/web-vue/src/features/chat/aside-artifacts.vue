<script setup lang="ts">
import type { ArtifactDescriptor } from "@openagentkit/sdk/protocol";
import { DownloadIcon, FileTypeIcon, fileIconType } from "@openagentpack/kit-chat-ui-vue";
import { computed, ref, watch } from "vue";
import { useTranslation } from "../../i18n/index.ts";
import { canPreviewSessionArtifact } from "../../lib/session-artifacts.ts";
import AsideName from "./aside-name.vue";

const props = defineProps<{
	artifacts: ArtifactDescriptor[];
	viewport: HTMLElement | null;
	onArtifactOpen: (fileId: string, contentType?: string) => void;
	onArtifactDownload: (fileId: string) => void;
}>();
const { t } = useTranslation("chat");
const list = ref<HTMLUListElement | null>(null);
const focused = ref<string>();
const total = computed(() => props.artifacts.length);
const virtual = computed(() => total.value > 40);
const pitch = ref(0);
const start = ref(0);
const end = ref(24);
const OVERSCAN = 6;

// 产物和其余分区共享面板滚动容器。Agent 描述折叠或换行时，列表起点也会移动。
watch(
	[list, () => props.viewport, virtual, total],
	([element, panel, enabled], _, cleanup) => {
		if (!element || !panel || !enabled) return;
		const sync = () => {
			const step = pitch.value;
			if (!step || !panel.clientHeight) return;
			const top = panel.getBoundingClientRect().top + panel.clientTop - element.getBoundingClientRect().top;
			start.value = Math.max(0, Math.min(total.value, Math.floor(top / step)) - OVERSCAN);
			end.value = Math.min(total.value, Math.max(0, Math.ceil((top + panel.clientHeight) / step)) + OVERSCAN);
		};
		const measure = () => {
			const row = element.querySelector("li");
			const step = row?.getBoundingClientRect().height || row?.offsetHeight;
			if (step) pitch.value = step;
			sync();
		};
		const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		resize?.observe(panel);
		if (panel.firstElementChild) resize?.observe(panel.firstElementChild);
		panel.addEventListener("scroll", sync, { passive: true });
		window.addEventListener("resize", measure);
		measure();
		cleanup(() => {
			resize?.disconnect();
			panel.removeEventListener("scroll", sync);
			window.removeEventListener("resize", measure);
		});
	},
	{ flush: "post" },
);

const focusedIndex = computed(() =>
	focused.value ? props.artifacts.findIndex((item) => item.file_id === focused.value) : -1,
);
const rows = computed(() => {
	const first = virtual.value ? Math.min(start.value, total.value - OVERSCAN) : 0;
	const last = virtual.value ? Math.min(end.value, total.value) : total.value;
	const indexes = Array.from({ length: last - first }, (_, index) => index + first);
	const focus = focusedIndex.value;
	// 保留焦点行和相邻行，鼠标滚远后仍可通过 Tab / Shift+Tab 继续操作。
	if (focus >= 0) {
		for (let i = Math.min(first - 1, focus + 1); i >= Math.max(0, focus - 1); i--) indexes.unshift(i);
		for (let i = Math.max(last, focus - 1); i <= Math.min(total.value - 1, focus + 1); i++) indexes.push(i);
	}
	return indexes.map((index) => {
		const file = props.artifacts[index]!;
		const name = file.filename || file.file_id;
		return {
			file,
			name,
			index,
			icon: fileIconType(name, file.content_type) ?? ("file" as const),
			previewable: canPreviewSessionArtifact(name, file.content_type),
		};
	});
});
const step = computed(() => (virtual.value ? pitch.value : 0));
</script>

<template>
	<ul ref="list" class="relative min-w-0" :style="step ? { height: `${total * step}px` } : undefined">
		<li
			v-for="{ file, name, index, icon, previewable } in rows"
			:key="file.file_id"
			:aria-setsize="total"
			:aria-posinset="index + 1"
			:class="step ? 'absolute inset-x-0' : ''"
			:style="step ? { top: `${index * step}px` } : undefined"
			class="-mx-1 flex h-9 min-w-0 items-center gap-1 rounded-[var(--kit-radius-control)] px-1 py-0.5 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] motion-reduce:transition-none"
			@focusin="focused = file.file_id"
			@focusout="focused = undefined"
		>
			<component
				:is="previewable ? 'button' : 'span'"
				v-bind="previewable ? { type: 'button', 'aria-label': t('aside.openFile', { name }), onClick: () => onArtifactOpen(file.file_id, file.content_type) } : {}"
				class="flex h-full min-w-0 flex-1 items-center gap-2 rounded-[var(--kit-radius-control)] text-left"
				:class="previewable && 'cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]'"
			>
				<span aria-hidden="true" class="grid size-5 shrink-0 place-items-center rounded-[var(--kit-radius-xs)] bg-[var(--kit-bg-subtle)]">
					<FileTypeIcon :type="icon" :size="16" />
				</span>
				<AsideName :name="name" file />
			</component>
			<button
				type="button"
				:aria-label="t('aside.downloadFile', { name })"
				:title="t('aside.download')"
				class="grid size-8 shrink-0 cursor-pointer place-items-center rounded-[var(--kit-radius-control)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-nav-active)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-reduce:transition-none"
				@click="onArtifactDownload(file.file_id)"
			>
				<DownloadIcon :size="14" />
			</button>
		</li>
	</ul>
</template>
