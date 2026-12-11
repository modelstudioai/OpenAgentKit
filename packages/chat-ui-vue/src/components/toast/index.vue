<script setup lang="ts">
import { computed } from "vue";
import { XIcon } from "../icons/index.ts";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { useKitPortalContainer } from "../kit-portal/index.ts";
import type { ToastItem } from "./store.ts";
import toastStrings, { type ToastStrings } from "./strings.ts";

const props = defineProps<{
	/** 当前通知列表（受控），时序（自动到期）由 useToasts 管理。 */
	toasts: ToastItem[];
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ToastStrings>;
}>();

const emit = defineEmits<{ dismiss: [id: string] }>();

const labels = computed(() => resolveStrings(toastStrings, useKitLocale(), props.strings));
// 在 computed 内调用才具备响应性；未配置 Provider 时回退 body。
const portalTarget = computed<HTMLElement | string>(() => useKitPortalContainer() ?? "body");
</script>

<template>
	<!-- 弹层容器不拦截点击，卡片自身恢复 pointer-events；fixed 定位不受 contents 祖先影响。 -->
	<Teleport :to="portalTarget">
		<div
			v-if="toasts.length"
			aria-live="assertive"
			class="pointer-events-none fixed top-6 right-6 z-[9999] flex w-[360px] max-w-[calc(100vw-3rem)] flex-col gap-4"
		>
			<div
				v-for="toast in toasts"
				:key="toast.id"
				role="alert"
				class="pointer-events-auto flex gap-4 rounded-[var(--kit-radius-panel)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] px-6 py-5 shadow-[var(--kit-shadow-notification)] [animation:var(--kit-animate-overlay-in)]"
				:class="toast.description ? 'items-start' : 'items-center'"
			>
				<svg
					v-if="toast.variant === 'success'"
					aria-hidden="true"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.65"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="size-6 shrink-0 text-[var(--kit-success)]"
				>
					<!-- 圆圈对勾（lucide CircleCheck 24/1.65），与标题等高顶对齐。 -->
					<path d="m9 12 2 2 4-4" />
					<circle cx="12" cy="12" r="9" />
				</svg>
				<svg
					v-else
					aria-hidden="true"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.65"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="size-6 shrink-0 text-[var(--kit-danger)]"
				>
					<!-- 圆圈 X（bailian-web BfalPlaystationX 24/1.65），与标题等高顶对齐。 -->
					<path d="m8.5 8.5 7 7m-7 0 7-7M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18" />
				</svg>
				<div class="min-w-0 flex-1">
					<p class="text-[length:var(--kit-text-heading)] leading-[1.5] text-[var(--kit-fg)]">{{ toast.title }}</p>
					<p
						v-if="toast.description"
						class="mt-2 text-[length:var(--kit-text-base)] leading-[1.571] text-[var(--kit-fg)] [overflow-wrap:anywhere]"
					>
						{{ toast.description }}
					</p>
				</div>
				<button
					type="button"
					:aria-label="labels.close"
					class="grid size-6 shrink-0 cursor-pointer place-items-center rounded-[var(--kit-radius-xs)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
					@click="emit('dismiss', toast.id)"
				>
					<XIcon :size="16" />
				</button>
			</div>
		</div>
	</Teleport>
</template>
