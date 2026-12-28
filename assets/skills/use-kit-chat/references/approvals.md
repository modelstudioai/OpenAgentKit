# 工具审批

使用已有对话结果和 `ToolApprovalCard`。卡片内联显示冻结的工具参数，允许与拒绝均为直接单击提交。
接入 `chat.submitApproval` 和 `chat.refreshApprovals` 两个回调，见[可编译示例](../examples/approval-list.tsx)。

`requires_action` 属于当前回合。草稿保持可编辑，普通提交应禁用。
拒绝只针对一个工具调用，停止整个会话须发起独立中断操作。

| 审批状态 | 交互 |
| --- | --- |
| `pending` 且 `actionable` | 审阅当前参数后允许或拒绝 |
| `submitting` | 阻止重复提交 |
| `submitted` | 等待 Provider 执行事件 |
| `uncertain` | 先刷新，再由用户明确决定是否再次提交 |
| `stale` | 刷新当前待审批集合 |

用当前 `batch_id` 和 `call_id` 标识决定。提交 `result: "allow"` 或 `"deny"`。
可选的 `deny_message` 在 Kit 中最多 200 字符。保留冻结的工具参数，历史审批、未知工具和信息不完整的审批均为只读。

控制器会在提交前刷新待审批集合，并拒绝已变更或失效的确认。后端须独立验证应用身份、
会话归属、当前待审批批次与调用，以及是否已有回复。

响应丢失时，后端可能已收到决定。审批提交禁止自动重试。控制器会尝试查询，若结果仍为
`uncertain`，提供 `refreshApprovals()`。只有刷新后仍可操作的审批才能由用户再次确认。

apply、destroy 和发布等资源操作各自遵循计划和显式确认流程，工具审批的授权仅用于当前工具调用。

## 本机 Function

通过 [本机工具示例](../examples/local-tools.ts)把已经连接的桌面宿主或 CLI 适配器交给
`createLocalToolsController`。浏览器只传递请求，不导入 Node 运行时。一个会话只在一个页面连接一台电脑。
先执行 `connect()` 发现本机能力，再根据用户勾选项调用 `enable(ids, false)`，每次发送前等待
`beforeSend(sessionId)`。订阅 `LocalToolsState`，展示 `pending` 的名称和参数，用户操作后调用
`decide(allow)`。切换会话、身份或卸载页面时释放原连接。

服务端的 `LocalToolState` 只返回入口支持状态及当前待办 `LocalToolCall`。
Kit 在管理员显式确认发布后，为本批新建的 Agent 自动注册七个文件和终端函数、`kit_local_catalog`、`kit_local_call` 和 `kit_ask_user`。
调用入口不授予本机权限，成员连接、勾选并启用后才会提供工具清单。已有 Agent、历史版本和会话不会自动升级。
只有 `mode="preset"` 时才能启用本机工具。若返回 `unsupported`，保留普通聊天入口。文件和终端函数直接调用。MCP 和 Skill 的授权清单由本机通过 `kit_local_catalog` 返回，切勿改写会话工具配置。
控制器核对请求事件、线程和调用标识后回填 `function_call_output`。不要将其提交到云端工具审批接口，
也不要从历史消息重放。回填结果不明时先核对待办，避免再次执行本机操作。
远端确认回合中断后调用 `refresh(false, true)`，取消在途本机操作并丢弃旧结果。


## 智能体澄清

新建并发布的 Agent 可调用 `kit_ask_user`。收到等待信号后通过
`client.clarifications(sessionId)` 查询已核验的当前待办。React 与 Vue 的
`ClarificationCard` 由调用方传入待办及 `onResponse`，使用
`client.submitClarification(sessionId, response)` 提交，继续读取同一会话的事件流。
接自建后端时在 `ClientOperations` 注入两个同名操作。
