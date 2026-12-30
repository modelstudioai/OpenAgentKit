<script setup lang="ts">
import { Tooltip } from "@openagentpack/kit-chat-ui-vue";
import { computed } from "vue";

const props = defineProps<{ name: string; file?: boolean }>();
// 用可收缩的前段承接省略号，保留文件扩展名或工具名末尾的区分信息。
const pieces = computed(() => {
	const chars = Array.from(props.name);
	const suffix = props.file ? 8 : 7;
	if (chars.length <= suffix) return [props.name];
	return [chars.slice(0, -suffix).join(""), chars.slice(-suffix).join("")];
});
</script>

<template>
	<span v-if="!pieces[1]" class="min-w-0 flex-1 truncate">{{ name }}</span>
	<Tooltip v-else side="left" class-name="block min-w-0 flex-1">
		<span class="flex min-w-0">
			<span class="truncate whitespace-pre!">{{ pieces[0] }}</span>
			<span class="max-w-full shrink-0 truncate whitespace-pre!">{{ pieces[1] }}</span>
		</span>
		<template #content>{{ name }}</template>
	</Tooltip>
</template>
