---
name: kit-components
description: "用 OpenAgentKit 的 React 或 Vue 3 组件搭建对话界面。适用于组件选型、三栏布局、消息渲染、附件输入和工具审批界面。"
---

# Kit 对话组件

## 确定目标框架

1. 用户已在本次任务中明确指定 React 或 Vue 时，以该选择为准。
2. 用户未指定时，检查已有目标项目的页面、应用入口和 `package.json` 中的 `react` 或 `vue`
   依赖。Monorepo 按目标应用所在的 workspace 判断。能确定时直接采用该框架。
3. 仍无法确定时进入 Question 阶段。新建项目且用户未指定框架时也进入该阶段。
4. 框架确定后，按对应组件包的 `peerDependencies` 核对目标项目的实际版本。React 路径要求
   `react` 和 `react-dom` 满足 `^18 || ^19`，Vue 路径要求 `vue` 满足 `^3.5.0`。新建项目选用
   兼容版本。已有项目版本不兼容时，说明实际版本和支持范围，由用户决定升级或在独立应用中接入后再继续。

按已确定的框架选择组件包、SDK 适配入口及示例。同一目标同时使用 `kit-components` 和
`use-kit-chat` 时，复用该选择。

### Question 阶段

询问「这次对话页面用 React 还是 Vue 3？」。宿主提供提问工具时，列出 `React` 和 `Vue 3`
两个选项。也可以直接在对话中提问。等用户给出明确答复后，先核对版本，再选择示例和生成代码。

## Vue 3 接入

- 使用 `@openagentpack/kit-chat-ui-vue` 的公开组件和 Vue 具名插槽。[Vue 三栏布局](examples/layout.vue)
  组合 `Layout`、`SessionList`、`Chat` 和 Agent 信息区，会话数据和回调由调用方提供。
- 组件包通过仓库 workspace 使用。独立项目可按 [Vue 源码复制指南](references/vue-copy-in.md)
  准备 Kit SDK 和类型依赖，再复制所需组件。附件输入可复制 `attachments` 条目。
- 在 Tailwind v4 样式入口引入 `@openagentpack/kit-chat-ui-vue/theme.css`。copy-in 项目引入复制的
  `theme.css`。通过 `@source` 扫描组件及示例实际所在目录的 `.vue`、`.ts` 文件。
- 需要绑定真实会话、发送或工具审批时，使用 `use-kit-chat` Skill 的 Vue 接入示例。

## React 接入

用 `@openagentpack/kit-chat-ui` 的公开组件搭建所需界面。按[复制组件和 Kit SDK](references/copy-in.md)将所需组件、
主题和 SDK 源码复制进应用。用 `--example` 复制示例时，脚本会生成组件和 SDK 的相对导入路径。

### 选择页面组合

- **完整会话页或工作台**可从[工作台布局](examples/layout.tsx)开始。将 `SessionSidebar` 放进
  `Layout.sidebar`，当前会话的 `Chat` 放进 `children`，Agent 信息和资源放进 `Layout.aside`。
  用 `AgentHeader` 渲染页头和资源开关。需要绑定 Client 和 Provider 时，参考 `use-kit-chat`
  Skill 的 `examples/experience.tsx`。
- **嵌入式对话**可用 `Chat` 展示消息和输入框。传入 `multiAgent={chat.multiAgent}` 展示内联子 Agent
  卡片。可用 `sender` 插槽自定义输入，也可以直接组合 `MessageList` 和 `Sender`。
- **开启对话**使用 `Prompts`，由调用方决定点击提示语后填入草稿还是直接发送。
- **输入与附件**使用 `Sender`、`Sender.Header`、`Attachments` 和 `Suggestion`。
- **内容渲染**使用 `Message`、`ReasoningBlock`、`ToolCallCard`、`ArtifactCard` 和 `Markdown`。
- **反馈和审阅**使用 `Actions`、`FileCard`、`CodeHighlighter`、`Mermaid` 和 `ToolApprovalCard`。
- **发现和用量**使用 `CategoryTabs`、`PlazaCard`、`MeterBar` 和 `ActivityHeatmap`。

接入样式或复制组件源码前，阅读[安装与配置](references/setup.md)。组件行为与职责见[组件组合](references/composition.md)
的相关章节。[API 参考](references/api.md)覆盖公开运行时导出、静态子组件和导出类型。
[示例参考](references/examples.md)与下列可编译源文件同源。

### 使用规则

1. 把 `useChat` 结果和应用回调传给组件。核心层负责 Stream、Request、Provider 和 Chat，
   React 将会话状态绑定到组件生命周期。组件只负责展示与交互，请求、百炼 SSE 解析、凭据和会话创建归上层。
   如需接入后端，可另用 `kit-chat-provider`，本目录可独立用于组合组件。
2. 保留 `ChatMessage` 以及核心层提供的消息和分片 ID。Provider 定义事件到消息的转换规则，
   Chat 持有重建后的消息，组件接收这些 Props。调用方也可提供同形的数据。累计快照可能替换或删除分片，
   动态分片须用稳定 ID 作为 key。
3. 连接恢复或等待工具审批时传入 `submitDisabled={!chat.canSend}`，草稿保持可编辑。
   `loading` 表示消息生成，文件上传用独立状态。
4. 调用方管理输入清理和文件上传。文件选择、粘贴、拖放统一走一个应用上传函数。
   文件上传成功后仍需显式挂载到会话。
5. 工具审批与破坏性操作都需显式确认。`ToolApprovalCard` 提交一次经审阅的决定，并等待服务端权威状态。
   破坏性操作由应用获取计划和确认令牌。
6. 使用 Tailwind 工具类和已有 `--kit-*` token，确保 Tailwind 能扫描复制后的组件源码。

### 示例

- [工作台布局](examples/layout.tsx)包含会话导航、中央 Chat 插槽、Agent 信息和资源、响应式面板及调用方控制的弹窗。
- [桌面侧栏与资源面板](examples/aside-panels.tsx)展示侧栏折叠把手、资源面板开关和可点击的产物行。
- [由 Hook 驱动的对话](examples/chat-runtime.tsx)展示多 Agent 历史、默认输入框和主 Agent 工具审批。
- [推理区生命周期](examples/reasoning.tsx)展示默认折叠的预览，以及状态变化时保留用户手动展开或折叠的选择。
- [附件输入](examples/attachment-sender.tsx)涵盖文件选择、粘贴与拖放、上传回调、失败和移除、保留草稿及自定义输入操作。
- [通用组件](examples/general.tsx)包含布局组合、页头、导航、状态辅助组件、轻提示、错误通知、确认预览和旧版 `ThreadPanel` 展示。
- [内容与反馈](examples/content.tsx)包含独立消息分片、整条消息、Markdown、代码、图表、文件、复制和受控反馈。
- [提示语与建议](examples/prompts-suggestion.tsx)演示插入草稿和支持键盘操作的斜杠菜单。
- [工具审批](examples/approvals.tsx)演示由调用方管理的审批决定、刷新和停止回调。
- [发现和用量](examples/discovery-usage.tsx)包含受控分类、Agent 卡片、额度进度条和活动摘要。

部分组件内置固定中文标签。需要修改文案时，优先使用现有的标签 Props。用户明确要求调整时，
可修改 copy-in 后的本地源码。
