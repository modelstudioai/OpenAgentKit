# 业务输入框组件设计方案

状态：设计对齐中，逐组件拍板。远端原型落码前用户在浏览器确认。
来源讨论：2026-11-20 组件设计会（Figma Solution 设计稿逐节点解析）。

## 背景与输入

新业务场景要基于现有 `@openagentpack/kit-chat-ui`（及 Vue 镜像）开发另一个业务输入框，
相比现有体验页 Sender，底部会新增很多附加能力入口。

设计稿来源（Figma Solution，经 DSL 解析）：

| 节点 | 内容 |
| --- | --- |
| `53:8949` / `53:5910` | Component 197「文本chat · 完整工具栏」：输入框整体（玻璃拟态卡 + 工具栏行 + 底部附加条叠层） |
| `60:2238` | 「添加 · 主菜单」：添加文件 / 技能▸ / MCP▸ / Agent▸，含分组线 |
| `60:2465` | 「技能 · 二级菜单」：技能行（图标+名称+描述）、查看更多 (8)、管理技能（钉底操作区） |
| `53:11829` | 「连接器 · 默认形态」：plug 图标圆钮（32×32，未选连接器时与添加钮同形态） |
| `53:11828` | 「连接器 · 已选 3+」：触发钮变胶囊（3 个 24×24 头像重叠堆叠 + `+1` 溢出计数） |
| `35:12584` | 「连接器 · 展开列表」：标题 → 分隔线 → 滚动列表（logo + 名称 + Switch 行）→ 分隔线 → 管理连接器（钉底） |

## 组件三原则（全部设计的判据）

1. **协议自定，不耦合业务**：命名与 props 全部中性（形态词），能力语义（知识/记忆/模型/技能）
   全在业务侧组合；Sender 不新增业务回调；组件不设 `type: "option" | "action"` 这类业务语义 prop。
2. **可插拔，业务轻松二开**：四条注入通道每个组件齐备——icon 用 `ReactNode` prop 任意注入；
   组件自有文案走 strings.ts + `strings` 覆盖（业务内容文案走 prop/children，组件词典不含菜单词条）；
   样式走 `className` + 语义 `classNames.*` 槽位 + `data-*` 状态钩子；结构走开放插槽，
   不用枚举 props 配置条目。二开根：组件只消费 CSS 变量 token，copy-in 后改业务主题变量即可换肤。
3. **UI 不必还原设计稿，效果业务自加**：默认视觉只用现有冻结 token（朴素版）；
   组件保证可加层的稳定锚点（根元素为普通 form、无 overflow:hidden 夹层、语义 classNames
   覆盖 root）。例外：流光边框 2026-11-23 已拍板进组件（`Sender` `glow` prop，见拆分表）；
   玻璃拟态卡仍不进组件，业务侧用包装层 + `:focus-within` + 自有 keyframes 实现，零组件改动。

## 总体拆分

```
<Sender variant="workspace">          ← 布局不动：编辑区在上 + 底行左 prefix / 右 suffix
  prefix:  [图标圆钮 添加] [连接器触发钮（空态圆钮 ↔ 已选 IconStack 胶囊）]
           [PillButton 知识] [PillButton 记忆] [PillButton 联网搜]
  suffix:  [模型选择器（Menu 组合）] [内置发送钮]
  dock:    [附加条目 ×N]           ← 开放槽位
</Sender>
```

| 项 | 决策 | 状态 |
| --- | --- | --- |
| 工具栏行布局 | 复用现有 `Sender` workspace variant（`packages/chat-ui/src/components/sender/index.tsx`），不新增布局 | 已拍板 |
| 编辑区高度行为 | 默认单行高度，内容超出跟随变高，**上限 200px**，再超出区域内滚动（`overflow-y: auto`）。复用 Sender 现有 `autoSize`（`minRows/maxRows × 行高 + 上下 padding` 折算 min/max-height，`useAutoRows`），200px 按 maxRows 折算：22px 行高 + 12px 上下 padding 时 8 行 = 188px、9 行 = 210px，落码按最终行高与 padding 取档或 px 覆盖 | 已拍板（2026-11-20，上限值用户定） |
| 流光边框 | `Sender` 新增 `glow?: boolean`（默认 false，中性形态命名，可再议）：开启时根 form 追加状态类并渲染 halo 层 `<span aria-hidden>`。**手法移植 agent-playground（设计师动效稿）履带式**：镜像闭环渐变（`#4fdcb4` ↔ `#ab8aff` 色表）劈上下半环反向平移（`background-position-x` ±0.5 loop，`animation-direction: reverse`），无需 `@property`；`loop = 2×实测宽度` 由 JS 写入（接缝对齐要求），周期 6s；描边环走 form `::before/::after`（1px 带，盖住边框线），光晕 = halo 层内光带复制 + 父层 `filter: blur(4px)` + mask 挖框内（filter 不与光带同层）。**色表即设计稿色**：设计稿 68:26065 渲染态为薄荷绿↔蓝紫渐变环，与 playground 取样色表一致；DSL stroke `#2AFF98` 单色是渐变被拍平的假象，以渲染为准（2026-11-23 渲染图实证）。色表/周期/几何冻结 theme.css token；RM `animation: none` 冻结静态彩环 | 已拍板方向（2026-11-23，进组件 + prop + 履带式手法 + 渲染色表；渲染效果浏览器确认中） |
| 胶囊触发钮 | 新 primitive，**命名 `PillButton`**（形态命名不绑宿主；与未来 `IconButton` 成族；否决 SenderPill/CapabilityButton），协议见下节 | 已拍板 |
| 圆形图标钮（32×32） | 不做组件：普通 button + 现有 ACTION 类，业务 6 行组合；复用出现再提 `IconButton` | 已拍板 |
| 底部附加条 | 新增 `Sender.Dock`（对齐 `Sender.Header` 先例）：渲染为 form 的兄弟区域（叠层几何要求 dock 在 form 元素外），组件固定 z 顺序（form 在上）+ 默认间距，业务经 `classNames.dock` 负 margin 实现设计稿「压边叠层」 | 待定 |
| Dock 条目 | 不预抽：形态单一且无第二调用方，业务组合现有 chip/Menu；等第二形态出现再提 `DockItem` | 已拍板 |
| 模型选择器 | 纯 Menu 组合，零新增导出（Tag/瓦片均业务组合，唯一协议增量 = MenuItem `disabled`），见下节 | 已拍板（2026-11-24） |
| 「添加」菜单 | Menu 包装层扩展，见下节 | 已拍板（协议级） |
| 连接器触发钮形态 | 业务组合：空态 = 圆形图标钮（同「不做组件」决策）+ plug 图标；已选态 = 业务在钮内渲染 `IconStack`，形态派生全在业务 | 已拍板 |
| 连接器面板 | 纯组合：MenuLabel + 分隔线 + 滚动行（MenuItem + trailing Switch）+ 分隔线 + 钉底「管理连接器」，与「添加」菜单同构 | 已拍板 |
| `Switch` | 自研受控开关（role="switch"），不引 Radix、零新增依赖 | 已拍板 |
| `IconStack` | 重叠堆叠展示 primitive（堆叠 + 白描边 + 溢出 `+N`），中性形态命名（否决 AvatarGroup 偏头像语义） | 已拍板 |
| `MenuLabel` | 面板标题区（Radix Label 薄包装）；Beta 角标等附加物业务塞 children，不进协议 | 已拍板 |

## 「添加」菜单协议（已拍板）

现有 Menu 包装层（`packages/chat-ui/src/components/menu/index.tsx`）只有
`Menu / MenuTrigger / MenuContent / MenuItem` 四件套。补齐：

### 新增导出（定型薄包装，Radix 能力原样透传）

| 导出 | 职责 | 关键 props |
| --- | --- | --- |
| `MenuSeparator` | 分组线，1px token 分隔 | Radix Separator 透传 + `dashed?: boolean`（默认实线，虚线用于轻分组） |
| `MenuSub` | 二级菜单根 | Radix Sub 透传 |
| `MenuSubTrigger` | 二级触发行 | `icon?` `children` `description?` `trailing?` `chevron?=true` |
| `MenuSubContent` | 二级面板，自动避让翻面 | Radix SubContent 透传 |
| `MenuItem`（扩展） | 菜单行 | `icon?` `children` `description?` `trailing?` `active?` `disabled?`（2026-11-24 补，模型选择器禁用态证据；Radix 透传 + `data-disabled` 灰显钩子） |

### MenuItem 行布局协议

`[icon 16] [children 主文案 grow] [description ellipsis 弱化] [trailing]`，
四段全部可缺席，缺省退化为纯文字行；一个语义一个 prop，不留平行通道。

### 右侧插槽唯一规则（统一 chevron 与选中勾）

- 内置图形只是 `trailing` 缺席时的**默认值**，不是独立元素：
  SubTrigger 缺省渲染 chevron-right；MenuItem 定义 `active` 时缺省渲染选中勾。
- 业务传 `trailing={<MyIcon />}` 即整体接管右侧（换图标、换形态走这一个插槽）；
  `chevron={false}` 用于既不传 trailing 也不要指示。
- 不存在「内置图形与 trailing 同时渲染」的状态。

### 选中态（active）

- `active?: boolean` 是**业务派生的状态输入**：业务从 sender 草稿扫描 `/name ` 标记
  （如 `draftSkills.includes(s.name)`）决定取值，组件不感知 sender；
  草稿删除标记后业务重渲染即回到 false。
- 定义 `active` 后行角色升级为 `menuitemcheckbox` + `aria-checked`；
  内置勾样式经 `[data-active]` CSS 钩子覆盖。

### 分区与键盘

- 「选项区滚动 + 操作区钉底」= 组合（滚动 div + `MenuSeparator`），不引入组件概念；
  设计稿里「管理技能」与普通条目 anatomy 相同，钉底是分区组合的结果。
- 键盘导航、typeahead、Escape、焦点圈由 Radix 提供；键盘导航跨分区不受滚动容器影响。

### 业务侧职责

添加按钮 = `MenuTrigger asChild` + 圆形图标钮；菜单词条（添加文件/技能/MCP/Agent/查看更多/
管理技能）与点击行为全部业务 i18n + 回调；技能数据与 `/` 触发的 Suggestion 共用同一份
数据源，两个入口互不耦合；二级菜单选中技能 = `senderRef.replaceRange(caret, caret, "/name ")`。

## 连接器协议（已拍板）

### 新增导出

| 导出 | 职责 | 关键 props |
| --- | --- | --- |
| `IconStack` | 重叠堆叠展示：`24px` 圆形条目、负间距重叠、`1px` 白描边、溢出渲染 `+N`（13px/500）。纯展示，不感知业务 | `items: ReactNode[]` `max?=3` `className` |
| `Switch` | 自研受控开关：`role="switch"` + `aria-checked` 的 button，轨道/滑块消费 kit token（on = `--kit-accent`，滑块白底投影）；过渡走 `--kit-duration-fast` + `--kit-ease-out`，`prefers-reduced-motion` 降级 | `checked` `onCheckedChange?` `disabled?` |
| `MenuLabel` | 面板标题区（连接器标题），Radix Label 薄包装，默认 `--kit-text-label` | Radix 透传 |

Switch 自研（不用 Radix）的理由：形态就是一个 button + 两段 CSS，自研零依赖、皮完全走 token，
也避免为菜单行内的「纯视觉」用法引入库控件的可焦点行为。

### 触发钮形态（业务派生）

- 空态：`MenuTrigger asChild` + 圆形图标钮 + plug 图标（=「圆形图标钮不做组件」决策直接适用）。
- 已选态：同一钮内渲染 `<IconStack items={选中项 logo} max={3} />`；
  空态/胶囊的切换由业务的选中列表派生，组件不做形态枚举。
- 无障碍：钮上 `aria-haspopup="menu"`；堆叠条目 `aria-hidden`，名称靠 `aria-label` 表达。

### 菜单行 = MenuItem + trailing Switch

- 行 anatomy 完全复用 MenuItem 协议：`[icon logo] [children 名称] [trailing Switch]`；
  行高 `min-h-9`（36px）与设计稿行高一致。
- **Switch 在菜单行内是纯视觉指示**：业务传 `aria-hidden` + `pointer-events-none` +
  `tabIndex={-1}`（守「不得嵌套交互元素」红线），点击整行切换，状态业务持有。
- 行语义沿用 active 规则：业务传 `role="menuitemcheckbox"` + `aria-checked`；
  勾形态这里不适用 → 业务不传 `active`，用 `trailing` 接管右侧（右侧插槽唯一规则自洽）。
- **切换不关菜单**：Radix Item 选中默认关菜单，多选场景业务在 `onSelect` 里
  `preventDefault`（文档化模式，组件不加开关 prop）。

### 分区

与「添加」菜单同构：标题区（MenuLabel）→ 分隔线 → 滚动选项区
（`max-h` + `overflow-y-auto overscroll-contain` div，设计稿视口 216px）→ 分隔线 →
钉底「管理连接器」（settings 图标 + 文字，与「管理技能」同款组合）。


## PillButton 协议（已拍板）

| 场景 | 形态 |
| --- | --- |
| 默认 | `[icon 16] [主文案 13px] [chevron-down 14]`，32px 胶囊，border/hover 走 token |
| 已选计数 | trailing 从 chevron 变为计数（如 `3`）——右侧插槽唯一规则的直接应用 |

- props：`icon?: ReactNode` `children: ReactNode`（主文案，业务 i18n）`trailing?: ReactNode`
  `chevron?: boolean = true` `className`。
- 右侧插槽唯一规则与 MenuItem 相同：内置 chevron-down 只是 trailing 缺席时的默认值；
  计数展示 = 业务 `trailing={<span>3</span>}` 接管，不设 `count` prop（避免与 trailing 平行两条通道）。
- **无 active 态**：设计稿没有任何选中视觉证据（按钮无底色变化），按不预建原则不做；
  真出现单开形态（如联网搜开关亮起）再加。
- 工具栏触发钮角色：作为 `MenuTrigger asChild` 的子元素使用；与 `MenuSubTrigger` 的区别是
  SubTrigger 是面板内的行，PillButton 是独立 button。

## 知识库面板（已拍板）

- 分区公式同前两例：标题 → 分隔线 → 滚动行区 → 分隔线（dashed）→ 钉底「新建知识库」。
- 标题行计数：「选择知识库 + 已选 3 个」= `MenuLabel` 定为 flex 行，业务在 children 里组合
  （grow 标题 + 计数 span），不给 MenuLabel 加 trailing prop。
- 两行行（56px：icon 20 + 名称 13/600 + 元信息 12px 堆叠 + 勾）= **MenuItem 复用**：
  两行块业务在 children 里 flex-col 组合；`active` 提供 `aria-checked` / 内置勾 /
  `data-active` 钩子。不新增 MenuRow——单一调用方，第二形态出现再提（同 Dock 条目逻辑）。
- **内置勾颜色统一 `--kit-accent`**（kit 皮 #4f46e5；连动添加菜单 active 勾，由 --kit-fg 改
  accent）；选中行底色业务经 `data-[active]` 钩子覆盖（设计值 `#F0F7FF`）。
- 面板宽度由业务固定（设计值 310px，示例 `w-[310px]`）：active 勾的出现/消失会改变行的
  固有宽度，多选面板不固定宽度时整个面板会随勾选抖动；行内文本 ellipsis 吸收。
- 切换不关菜单：`onSelect` 里 `preventDefault`，模式同连接器。


## 模型选择器面板（已拍板 2026-11-24）

来源：Figma 节点 `108:44896`「Dropdown Raw Menu」（362×431，radius 12）。结论：**纯 Menu
组合，零新增导出**——维持拆分表「模型选择器不预抽」决策，每一段都落在既有协议上。

| 面板段 | 映射 | 说明 |
| --- | --- | --- |
| 模式行（AUTO/性能/均衡/经济，68px） | `MenuItem` | icon = 32×32 瓦片（业务组合，圆图标钮不做组件决策适用）；children = 名称 + 标签组合；description = 副文案；trailing = info-circle（悬浮说明业务侧实现，tooltip 组合） |
| 分隔线 | `MenuSeparator` | 实线 |
| 分组标题（推荐模型/官方推荐/图片视频识别推荐） | `MenuLabel` | 「更多模型」链接 = 业务 children 组合（grow 标题 + link），不加 trailing prop |
| 模型行（56px） | `MenuItem` 两行行复用 | logo 瓦片 20×20 塞 icon；children flex-col（名称 + 描述），同知识库两行行 |
| 选中态 | `active` | 内置勾统一 `--kit-accent`；选中底色业务 `data-[active]` 覆盖（设计值 `#F0F7FF`）；两层（模式/模型）都是 active 单选，互斥语义业务自管，组件不感知 |
| 禁用态 | `disabled` | MenuItem 唯一协议增量（2026-11-24 拍板）：Radix 透传 + `data-disabled` 灰显钩子（设计稿整行 opacity 0.5） |
| 面板宽度 | 业务固定 | 设计值 362px（勾抖动教训同知识库） |

- 右侧插槽唯一规则的直接推论：模式行 trailing 被 info-circle 接管，选中态**只有底色无勾**；
  模型行 trailing 缺席，选中出内置勾。设计稿该帧未画模式行选中态，此推论落码时以渲染为准补验。
- Tag（描边 19px 能力标签）与 Hot mini（蓝底 `#2564F8` 白字）**不进组件库**：唯一调用方是
  本面板，业务组合 span；模型标签第二场景出现（会话头部/消息元信息）再提 primitive。
- 选中即关菜单：单选语义走 Radix 默认（对比连接器/知识库多选 preventDefault 不关）。
- 触发钮：suffix 处普通 button + MenuTrigger asChild，文案 = 当前模型/模式名，业务派生
  （该帧未画触发钮，形态沿用现有圆钮/胶囊规则）。
- 可读性替换（落码同步标注）：Tag 文字 10px `#14151C66` 对比度不达标 → 11px `--kit-fg-muted`
  档；Hot 文字 10px 低于 11px 功能文字下限 → 11px（白字不变）；名称 12px `#14151CCC` →
  `--kit-text-caption` 档；分组标题 14px/500 → `--kit-text-label`
  档；「更多模型」`#1677FF` 为设计稿 antd link 色，kit 皮由业务 token 覆盖。
- 设计值出处：模式行 32 瓦片底 `#14151C0A`、Hot 底 `#2564F8`、Tag 边 `#E9E9ED` radius 4、
  模式图标彩色（紫 `#531DAB`/青 `#08979C`/蓝 `#2564F8`/绿 `#A0D911`）、禁用 opacity 0.5，
  均来自节点 108:44896 的 DSL；logo 为品牌图，业务以 img 注入。


- 面板默认 kit token（`--kit-radius-sm` 9px、`--kit-shadow` 等）；设计稿的 16px 圆角、
  32px 行高等由业务 className 覆盖。同一份业务组合代码，两种皮都成立。
- 可读性替换：设计稿弱化文字 `#14151C66` / `#14151C99` 对比度低于 4.5:1，
  原型统一取 `#5f656e`（白底达标），落码时同步标注。
- kit token 值出处：`packages/chat-ui/src/theme.css`
  （radius-sm 9px、shadow、bg-subtle `#f6f7fb`、fg `#101322`、fg-muted `#5b6478`）。

## 交互原型

[composer-add-menu-prototype.html](./assets/composer-add-menu-prototype.html)（自包含单文件）：

- 「添加」主菜单 + 技能二级菜单完整交互；技能行点击插入 chip、编辑器退格删除 chip 后
  菜单 active 双向同步（真实 input 事件驱动）；已选行点击 = 移除（业务 toggle 示意）。
- 连接器演示：触发钮空态圆钮 ↔ 已选堆叠胶囊形态切换（IconStack 溢出 `+1`）；
  行内 Switch 纯视觉、点整行切换且菜单保持打开（preventDefault 模式）；
  钉底「管理连接器」。
- 知识库演示：PillButton 触发钮（无选中时 chevron、有选中时计数接管右侧）；
  MenuLabel 计数标题行（已选 N 个随勾选实时变）；两行行 active（勾 + 选中底色）；
  勾色统一 accent（连动添加菜单 active 勾）。
- 编辑区高度演示：默认单行 → 输入多行内容跟随变高 → 200px 封顶 → 再超出区域内滚动。
- 模型选择器演示：suffix 触发钮（旗舰）打开面板；模式区 4 行（32 瓦片 + 标签组 + Hot +
  info trailing）与模型区单选（选中即关菜单、触发钮文案随选择派生）；模型行选中 = 内置勾
  + 选中底色、模式行选中 = 只有底色无勾（trailing 被 info 接管）；禁用行灰显点击无效；
  分组标题 MenuLabel + 「更多模型」链接。
- 流光边框演示：demo-bar「流光」开关 = `glow` prop 开/关；履带式彩环（playground 手法，
  薄荷绿↔蓝紫镜像色表 = 设计稿渲染色，6s 周流）+ blur 光晕层；RM 降级为静态彩环。
- 设计还原态 ↔ kit 默认态皮肤切换（演示原则 3：同一组合两种皮）。
- 交付前 impeccable detect 通过（0 问题）。

## 落码清单（拍板完成后）

1. chat-ui：Menu 导出族 + MenuItem anatomy + `active` + `disabled`；新增 `PillButton`、`IconStack`、`Switch`（自研，零新增依赖）、
   `MenuLabel`；strings 无新增（菜单词条全业务）。
2. chat-ui-vue：ADR-0028 同合同镜像，公开注入点同名插槽；`pnpm gen:chat-ui-vue` 同步主题/文案。
3. registry.json 依赖闭包、`src/index.ts` 公开导出、开发 Skill catalog 同步（`pnpm gen:skills`）。
4. 真实调用方：新业务场景页面；组件不 fetch 业务接口，数据与动作由 SDK hooks 或回调注入。

## 待拍板队列

1. Sender.Dock（溢出行为：换行 or 横滚未定）。
2. 流光边框渲染效果浏览器确认（色表已按设计稿渲染态定为 playground 取样表；玻璃拟态仍业务加层，随新业务落地自定）。
