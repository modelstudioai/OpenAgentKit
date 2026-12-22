# SidebarCollapseHandle 侧栏折叠把手

侧栏右缘垂直居中的 13×42 折叠胶囊，对齐 bailian-web 左菜单（Sidebar `collapseHandle`）：
默认灰底 `#F2F2F4`；展开态用 `SidebarCollapseIcon`、收起态用 `SidebarExpandIcon`（均为内置 60% 墨色）；hover 换白底与大扩散阴影。

定位是 `absolute right-0 + translateX(50%)`，调用方需放在与侧栏同宽、`position: relative`
的容器内——容器宽度过渡时把手自动跟随侧栏右缘。

## Props

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `collapsed` | `boolean` | 是 | — | 是否已收起，决定箭头方向与文案 |
| `onToggle` | `(() => void)` | 是 | — | 点击切换 |
| `hideOnMobile` | `boolean` | 否 | `true` | 移动端隐藏（抽屉形态无折叠入口） |
| `strings` | `Partial<SidebarCollapseHandleStrings>` | 否 | — | 覆盖折叠/展开两态文案 |
| `className` / `style` | — | 否 | — | 追加定位或样式 |
