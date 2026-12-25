# AsidePanel 资源面板内容

右侧资源面板的卡内结构与间距规范（设计稿 68:28061）。卡壳（灰底、描边、圆角、列留白）由 `Layout` 的
`DesktopAside` 提供；本组件负责标题行、滚动区与分区/行节奏，业务侧只组装内容，不再自行声明间距。

| 导出 | 用途 |
| --- | --- |
| `AsidePanel` | 固定标题，分区共用滚动容器。桌面水平内距 16px，分区与分隔线间距 8px |
| `AsidePanelSection` | 标题、数量与正文。正文上间距 4px，`divider` 控制顶部分隔线，`collapsible` 开启原生折叠，`indicator` 控制箭头 |
| `AsidePanelDivider` | 细实线，沿用面板内边线 |
| `AsidePanelRow` | 静态行最小高度 32px，图文间距 8px。`interactive` 开启悬停反馈并将最小高度调到 36px |
| `AsidePanelRowButton` | 最小高度 36px 的整行按钮，支持悬停与键盘聚焦环。同行有多个操作时用 `AsidePanelRow` 包裹并列按钮 |

多分区面板默认由外层滚动。仅在宿主明确分配了高度时使用 `scrollable` 让单个分区独立滚动，
避免在短窗口内把文件列表挤到不可见。

默认展开由 `defaultOpen` 控制。若需要在卸载面板后保留折叠偏好，在宿主中保存折叠 ID 集合，
向 `AsidePanel` 传入 `collapsedSections` 和 `onSectionToggle(sectionId, open)`，
并给分区传入稳定的 `sectionId`。受控分区以集合为准，标题翻译和数量变化不影响折叠状态。

与 `Layout` 的 `DesktopAside`（上、右、下各留白 8px，卡片圆角 12px）和 `AsideToggle`（内容区右上常驻开关，
top 24 / right 24，中心与标题行对齐）配合使用。
