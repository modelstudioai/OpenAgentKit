import type { ReactNode } from "react";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "../menu/index.tsx";
import { Tooltip } from "../tooltip/index.tsx";
import { builtinModels, builtinModes } from "./defaults.tsx";
import modelSelectorStrings, { type ModelSelectorStrings } from "./strings.ts";

export type { ModelSelectorStrings } from "./strings.ts";

/** 选择器条目：id 全局唯一（模式与模型共用一个受控 value），icon 用 ReactNode 注入自带颜色的
 * 品牌 mark；缺省目录的图标由组件内置的 QwenMark/DeepSeekMark/ZhipuMark/KimiMark 提供。 */
export interface ModelSelectorOption {
	id: string;
	name: string;
	/** 第二行说明；模式行与模型行都渲染（模型行缺省时不渲染，保持单行）。 */
	description?: string;
	/** 名称旁的描边小标签。 */
	tags?: string[];
	/** 模式行渲染视觉理解图标、模型行渲染「视觉理解」标签。 */
	vision?: boolean;
	icon?: ReactNode;
}

export interface ModelSelectorProps {
	value: string;
	onChange: (id: string) => void;
	/** 智能模式清单，缺省为内置 MA 目录；传入即整组替换（显示文案需自带本地化）。 */
	modes?: readonly ModelSelectorOption[];
	/** 推荐模型清单，缺省为内置 MA 目录；传入即整组替换。 */
	models?: readonly ModelSelectorOption[];
	strings?: Partial<ModelSelectorStrings>;
	/** 受控展开：传 true 后面板常开（点外部、Escape 与选中都不会关闭），不传保持组件自管理。 */
	open?: boolean;
}

const TRIGGER =
	"flex h-8 max-w-56 min-w-0 cursor-pointer items-center gap-1.5 rounded-[var(--kit-radius-control)] px-2 text-left transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-nav-active)] aria-expanded:bg-[var(--kit-nav-active)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

/* 行内图标位：模式行带浅底（infra 模式行 32 瓦片 fill-quaternary），模型行透明。 */
const MODE_TILE = "grid size-8 shrink-0 place-items-center rounded-[var(--kit-radius-chip)] bg-[var(--kit-bg-subtle)]";
const MODEL_TILE = "grid size-8 shrink-0 place-items-center rounded-[var(--kit-radius-chip)]";

/* 描边小标签（infra .tag：20 高、1px 边框）。 */
const OPTION_TAG =
	"flex h-5 shrink-0 items-center rounded-[var(--kit-radius-xs)] border border-[var(--kit-border)] px-2 text-[10px] leading-5 text-[var(--kit-fg-muted)]";

/* 分区标题对齐 infra .header/.title：padding 10 8、14px/700、默认文字色。
 * 基类 MenuLabel 自带 px-3 py-1.5，同属性同优先级时按生成顺序会被 px-3 压住，
 * 故内边距用 ! 强制；MenuContent 是 flex 列，标题与行都要 shrink-0，否则面板超高时
 * 被 flex-shrink 均匀压扁（行高 32px、文字叠行的回归）。 */
const SECTION_HEADER =
	"shrink-0 px-2! py-2.5! text-[length:var(--kit-text-base)]! leading-[var(--kit-leading-label)] font-bold text-[var(--kit-fg)]!";

/* 行级覆盖（infra .option：padding 12 16、icon 与内容 gap 12；Tailwind v4 同属性按数值序
 * 生成，大值覆盖小值；mx-1 对齐 infra .options 容器的 0 4px——行高亮块不贴面板边。
 * MenuItem 基类的 w-full 会让 mx-1 溢出右缘，覆盖回 w-auto 走 stretch） */
const OPTION_ROW = "mx-1 w-auto! shrink-0 gap-3 px-4 py-3";

/* 选中态对齐 agent-infra 模型选择器（antd controlItemBgActive）：
 * 行底 --kit-option-active-bg（浅色 #f0f7ff / 深色随主题）+ 名称 500；不用内置选中勾——active 仍传入以保留 aria-checked/data-active，
 * trailing 传占位节点接管行尾，抑制勾渲染。 */
const SELECTED_ROW_BG = "var(--kit-option-active-bg)";
const NO_CHECK_SLOT = <span aria-hidden="true" className="hidden" />;

const ChevronDownIcon = () => (
	<svg
		aria-hidden="true"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		strokeLinecap="round"
		strokeLinejoin="round"
		className="size-3.5 shrink-0"
	>
		<path d="m6 9 6 6 6-6" />
	</svg>
);

/* 视觉理解图标（infra BfalPhoto，lucide image 等价形 14px muted）。 */
const VisionIcon = () => (
	<svg
		aria-hidden="true"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		strokeWidth={1.5}
		strokeLinecap="round"
		strokeLinejoin="round"
		className="size-3.5 shrink-0 text-[var(--kit-fg-muted)]"
	>
		<rect x="3" y="3" width="18" height="18" rx="2" />
		<circle cx="9" cy="9" r="2" />
		<path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
	</svg>
);

function nameClass(selected: boolean): string {
	// infra 选中态：名称 700 → 500（.option-selected .modelName font-weight 500）。
	return `min-w-0 truncate text-[length:var(--kit-text-caption)] leading-5 ${selected ? "font-medium" : "font-bold"}`;
}

/** Sender 底栏模型选择器：智能模式 + 推荐模型两个分区，受控 value 在两份清单里查 id。
 * 选中项的 icon 同时回显在触发器上。 */
export function ModelSelector({ value, onChange, modes, models, strings: stringsOverride, open }: ModelSelectorProps) {
	const locale = useKitLocale();
	const strings = resolveStrings(modelSelectorStrings, locale, stringsOverride);
	const modeOptions = modes ?? builtinModes(locale);
	const modelOptions = models ?? builtinModels;
	const selectedMode = modeOptions.find((item) => item.id === value);
	const selectedModel = modelOptions.find((item) => item.id === value);
	const label = selectedMode?.name ?? selectedModel?.name ?? strings.triggerAria;
	const selectedIcon = (selectedMode ?? selectedModel)?.icon;
	return (
		<Menu open={open}>
			<MenuTrigger asChild>
				<button type="button" aria-label={strings.triggerAria} className={TRIGGER}>
					{selectedIcon ? (
						<span
							aria-hidden="true"
							className="flex size-5 shrink-0 items-center justify-center [&>img]:size-5 [&>svg]:size-5"
						>
							{selectedIcon}
						</span>
					) : (
						<span aria-hidden="true" className="size-5 shrink-0" />
					)}
					<span className="min-w-0 truncate text-[length:var(--kit-text-caption)] font-bold">{label}</span>
					<ChevronDownIcon />
				</button>
			</MenuTrigger>
			<MenuContent
				side="top"
				onCloseAutoFocus={(event) => event.preventDefault()}
				className="max-h-[45vh] w-[362px] gap-1! overscroll-contain overflow-y-auto! p-0! [--kit-radius:var(--kit-radius-control)]"
			>
				<MenuLabel className={SECTION_HEADER}>{strings.smartModes}</MenuLabel>
				{modeOptions.map((item) => (
					<MenuItem
						key={item.id}
						className={OPTION_ROW}
						active={value === item.id}
						trailing={NO_CHECK_SLOT}
						style={value === item.id ? { backgroundColor: SELECTED_ROW_BG } : undefined}
						icon={
							<span aria-hidden="true" className={MODE_TILE}>
								{item.icon}
							</span>
						}
						onSelect={() => onChange(item.id)}
					>
						<span className="flex min-w-0 flex-1 flex-col">
							<span className="flex min-w-0 items-center gap-2">
								<span className={nameClass(value === item.id)}>{item.name}</span>
								<span className="flex shrink-0 items-center gap-1">
									{item.tags?.map((tag) => (
										<span key={tag} className={OPTION_TAG}>
											{tag}
										</span>
									))}
									{item.vision ? <VisionIcon /> : null}
								</span>
							</span>
							{item.description ? (
								<span className="truncate text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]">
									{item.description}
								</span>
							) : null}
						</span>
					</MenuItem>
				))}
				{/* infra 两个分区之间是 antd Divider size="small"（上下 margin 8、左右在 .options 4px 内）；
				 * MenuContent 缺省行间 gap-0.5 与 antd options 的无缝堆叠不符，覆盖为 0。 */}
				<MenuSeparator className="mx-1 my-2" />
				<MenuLabel className={SECTION_HEADER}>{strings.recommended}</MenuLabel>
				{modelOptions.map((item) => (
					<MenuItem
						key={item.id}
						className={OPTION_ROW}
						active={value === item.id}
						trailing={NO_CHECK_SLOT}
						style={value === item.id ? { backgroundColor: SELECTED_ROW_BG } : undefined}
						icon={
							<span aria-hidden="true" className={MODEL_TILE}>
								{item.icon}
							</span>
						}
						onSelect={() => onChange(item.id)}
					>
						<span className="flex min-w-0 flex-1 flex-col">
							<span className="flex min-w-0 items-center gap-2">
								<span className={nameClass(value === item.id)}>{item.name}</span>
								{item.vision ? <span className={OPTION_TAG}>{strings.vision}</span> : null}
							</span>
							{item.description ? (
								/* tooltip 只挂在描述文字上：悬停描述行看全文，悬停条目其余区域不出气泡 */
								<Tooltip className="block w-fit max-w-full min-w-0" content={item.description} side="top">
									<span className="block truncate text-[length:var(--kit-text-caption)] leading-5 text-[var(--kit-fg-muted)]">
										{item.description}
									</span>
								</Tooltip>
							) : null}
						</span>
					</MenuItem>
				))}
			</MenuContent>
		</Menu>
	);
}
