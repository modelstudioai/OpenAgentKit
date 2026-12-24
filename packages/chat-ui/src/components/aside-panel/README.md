# AsidePanel 资源面板内容

右侧资源面板的卡内结构与间距规范（设计稿 68:28061）。卡壳（灰底、描边、圆角、列留白）由 `Layout` 的
`DesktopAside` 提供；本组件负责标题行、滚动区与分区/行节奏，业务侧只组装内容，不再自行声明间距。

| 导出 | 用途 |
| --- | --- |
| `AsidePanel` | 卡内容：标题行 32（16/500/24）+ 分区滚动区（左右 16、上 12、下 16、分区间 12） |
| `AsidePanelSection` | 分区：标题 14/500/22（左右 8），正文上间距 8、行间距 2、分区上下 12/8；可选 `divider` / `collapsible` / `indicator`（折叠箭头，传 false 只点标题无图标）/ `scrollable`（正文占满剩余高度并独立滚动，面板整体不滚） |
| `AsidePanelDivider` | 分区间虚线：9px 行内留白（上下 4）+ 1px dashed，左右内缩 4 |
| `AsidePanelRow` | 静态行：高 36、内边距 6/12、间距 8、圆角 12、文案 13/20；`interactive` 开启悬停底色 |
| `AsidePanelRowButton` | 可点击行：整行按钮，悬停底色与键盘聚焦环 |

与 `Layout` 的 `DesktopAside`（上、右、下各留白 8，卡片圆角 12）和 `AsideToggle`（内容区右上常驻开关，
top 24 / right 24，中心与标题行对齐）配合使用。
