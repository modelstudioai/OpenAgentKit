import type { ReactNode } from "react";
import type { KitLocale } from "../kit-i18n/index.ts";
import { DeepSeekMark, KimiMark, QwenMark, ZhipuMark } from "./brand-icons.tsx";
import { ModeAutoIcon, ModeBalancedIcon, ModeEconomyIcon, ModePerformanceIcon } from "./mode-icons.tsx";

/** 内置目录条目：字段是 ModelSelectorOption 的必填子集，结构上可直接赋给组件的 modes/models。 */
export interface BuiltinModeOption {
	id: string;
	name: string;
	description: string;
	tags: string[];
	vision: boolean;
	icon: ReactNode;
}

export interface BuiltinModelOption {
	id: string;
	name: string;
	vision: boolean;
	icon: ReactNode;
	/** 可选第二行说明；内置目录不配，传入自定义 models 时才有。 */
	description?: string;
}

type BuiltinModeId = "auto" | "balanced" | "economy" | "performance";

/** 智能模式显示文案：zh-CN 事实源、en 手工对齐（标签是数组型内容数据，不进 KitStringTable
 * 的 check:i18n 门禁）；文案沿用管理员端与 infra autoModelOptions 口径。 */
const MODE_COPY: Record<KitLocale, Record<BuiltinModeId, Omit<BuiltinModeOption, "id" | "icon">>> = {
	"zh-CN": {
		auto: {
			name: "AUTO",
			tags: ["智能路由", "1M"],
			description: "自动匹配合适模型，兼顾质量、速度与成本",
			vision: true,
		},
		balanced: {
			name: "均衡",
			tags: ["稳定均衡", "256K", "显式缓存"],
			description: "适合问答、摘要、抽取等主流生产任务",
			vision: true,
		},
		economy: {
			name: "经济",
			tags: ["高性价比", "256K", "显式缓存"],
			description: "适合分类、打标、改写等高频批量任务",
			vision: true,
		},
		performance: {
			name: "性能",
			tags: ["复杂推理", "1M"],
			description: "面向复杂推理与高难度任务，优先保障输出质量",
			vision: false,
		},
	},
	en: {
		auto: {
			name: "AUTO",
			tags: ["Smart routing", "1M"],
			description: "Automatically matches a suitable model, balancing quality, speed and cost",
			vision: true,
		},
		balanced: {
			name: "Balanced",
			tags: ["Stable & balanced", "256K", "Explicit cache"],
			description: "Fits mainstream production tasks like Q&A, summarization and extraction",
			vision: true,
		},
		economy: {
			name: "Economy",
			tags: ["Cost-effective", "256K", "Explicit cache"],
			description: "Fits high-frequency batch tasks like classification, tagging and rewriting",
			vision: true,
		},
		performance: {
			name: "Performance",
			tags: ["Complex reasoning", "1M"],
			description: "Built for complex reasoning and demanding tasks, prioritizing output quality",
			vision: false,
		},
	},
};

const MODE_IDS: BuiltinModeId[] = ["auto", "balanced", "economy", "performance"];

/** 模式行用语义图标（紫星 / 蓝滑块 / 绿折线 / 青仪表盘，对齐 infra 智能模式素材）；资产
 * 原尺寸 32px，直接铺满 32 瓦片。 */
const MODE_MARKS: Record<BuiltinModeId, ReactNode> = {
	auto: <ModeAutoIcon />,
	balanced: <ModeBalancedIcon />,
	economy: <ModeEconomyIcon />,
	performance: <ModePerformanceIcon />,
};

/* 菜单行品牌 mark 铺满 32 瓦片；触发器回显位由 TRIGGER_ICON 收回到 20。 */
const BRAND_MARKS: Record<"qwen" | "deepseek" | "zhipu" | "moonshot", ReactNode> = {
	qwen: <QwenMark size={32} />,
	deepseek: <DeepSeekMark size={32} />,
	zhipu: <ZhipuMark size={32} />,
	moonshot: <KimiMark size={32} />,
};

/** 员工端可选模型目录，对齐百炼 MA 文档 define-agent「可选模型」章节；普通模型按文档表格
 * 顺序平铺（不按厂商分组），brand 仅作图标映射与排序依据。管理员端同源清单见
 * apps/console/src/features/templates/managed-agent-models.ts（仅 id+name）。 */
const MODELS: { id: string; name: string; brand: keyof typeof BRAND_MARKS; vision: boolean }[] = [
	{ id: "qwen3.8-max", name: "Qwen3.8-Max", brand: "qwen", vision: true },
	{ id: "qwen3.8-flash", name: "Qwen3.8-Flash", brand: "qwen", vision: true },
	{ id: "qwen3.7-max", name: "Qwen3.7-Max", brand: "qwen", vision: false },
	{ id: "qwen3.7-plus", name: "Qwen3.7-Plus", brand: "qwen", vision: true },
	{ id: "qwen3.6-plus", name: "Qwen3.6-Plus", brand: "qwen", vision: true },
	{ id: "qwen3.6-flash", name: "Qwen3.6-Flash", brand: "qwen", vision: true },
	{ id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", brand: "deepseek", vision: true },
	{ id: "deepseek-v4.1-flash-1017", name: "DeepSeek-V4.1-Flash-1017", brand: "deepseek", vision: true },
	{ id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", brand: "deepseek", vision: false },
	{ id: "deepseek-v4-flash-0731", name: "DeepSeek-V4-Flash-0731", brand: "deepseek", vision: false },
	{ id: "glm-5.3", name: "GLM-5.3", brand: "zhipu", vision: false },
	{ id: "glm-5.2", name: "GLM-5.2", brand: "zhipu", vision: false },
	{ id: "glm-5.1", name: "GLM-5.1", brand: "zhipu", vision: false },
	{ id: "kimi-k3", name: "Kimi-K3", brand: "moonshot", vision: true },
];

/** 内置智能模式清单（按当前语言取显示文案）。 */
export function builtinModes(locale: KitLocale): BuiltinModeOption[] {
	return MODE_IDS.map((id) => ({ id, icon: MODE_MARKS[id], ...MODE_COPY[locale][id] }));
}

export const builtinModels: BuiltinModelOption[] = MODELS.map(({ id, name, brand, vision }) => ({
	id,
	name,
	vision,
	icon: BRAND_MARKS[brand],
}));
