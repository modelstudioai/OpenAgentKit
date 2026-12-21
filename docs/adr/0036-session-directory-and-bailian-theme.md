# ADR-0036：会话目录接口与百炼主题随包发布

## 背景

员工端侧栏通过 `SessionSidebar` 展示智能体分组、最近会话和搜索结果。业务侧（Solution）
也使用会话列表，并曾用 `SessionList` 和手写折叠区组合页面、单独维护百炼配色 token。
组件包需要明确会话目录的接入合同，并提供可随包升级的百炼主题入口。

## 决策

**会话目录接口**

- `groups: SessionSidebarGroup[]` 和 `recent: SessionSidebarPage` 是必填的根级属性，分别
  提供智能体分组和最近会话。分组按传入顺序展示，各组独立加载、分页和重试，最近会话
  也有自己的分页状态与回调。目录级 `loading`、`error` 和重试由调用方提供。
- `SessionSidebarSection` 的取值为 `"groups"` 或 `"recent"`。选择会话时回传会话摘要与
  来源分区，`activeSection` 和 `editing.section` 用于指定高亮与编辑所属的行。深链等
  外部导航默认按 `"groups"` 高亮，`activeGroupId` 用于展开对应的智能体分组。
- 行内搜索由 `searchInput` 和输入回调控制，`onOpenSearch` 可接入搜索弹窗。注入 `search`
  分页结果时显示后端检索结果，可覆盖尚未加载的历史会话。缺省 `search` 时，组件过滤
  已加载的会话。
- 侧栏外框、品牌、新建会话、导航和账号由调用方组装。`apps/web` 与 `apps/web-vue`
  均按 `groups` 和 `recent` 接入。Vue 版的交互对齐见 [ADR-0029](./0029-dual-framework-vue-implementation.md)。

**百炼主题随包发布**

`@openagentpack/kit-chat-ui/theme-bailian.css` 是独立的主题导出。消费方在 `theme.css`
之后导入该文件，应用百炼配色及输入框、产物卡的表面样式。圆角、字号、间距与动效由
`theme.css` 提供。色板参考 Console `antd-theme.ts` 和对话设计稿中的已验证配色。

## 理由

- 分组与最近会话各用一套分页数据，调用方可以分别更新列表、处理错误和触发重试。
- 同一会话可出现在分组和最近列表中，来源分区让选中与编辑状态落在对应的一行。
- 百炼配色通过组件包提供，消费方可以随包升级样式。

## 后果

- 接入方负责从 SDK 读取会话数据并处理分页、搜索和行操作，`SessionSidebar` 负责展示和回传交互。
  公开属性及类型见[组件说明](../../packages/chat-ui/src/components/session-sidebar/README.md)。
- 百炼配色的覆盖项与 `theme.css` 中的 `data-kit-appearance="bailian"` 同步维护。

## 备选方案

- 调用方用 `SessionList` 和折叠组件自行组装目录，同时维护分组、搜索和行操作交互。
- 调用方维护百炼主题覆盖文件，并随组件 token 变化同步更新。
