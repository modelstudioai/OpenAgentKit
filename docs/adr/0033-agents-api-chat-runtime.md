# ADR-0033：基础文本会话直连百炼 Agents API

## 背景

百炼 Agents API（Beta）的 Session、Turn 和 Item 与原生 Managed Agent 的会话事件合同不同。
两类会话需要在同一成员目录内继续使用，并维持 Kit v3 的历史分页和实时订阅。

## 决策

- Server 中的 Agents API 适配器直接请求 `/compatible-mode/v1`，使用 Kit 的分帧与
  `SessionEvent` 合同。适配器及会话路由层禁止依赖上游 `@openagentpack/sdk` 运行时。
- 以服务端的 Catalog slug 绑定和本地成员登录限定新入口。纯文本 Agent 使用
  `environment.type=none`。绑定使用独立的 Beta Agent，Catalog 的 MA 运行时配置只用于
  原生 MA 创建链路。原生 MA 的体验会话与管理员调试均由上游 SDK 的 `createRemoteSession` 创建。
  数据库记录每个会话创建时的 API，已存在记录默认原生 MA。
  关闭试点开关只停止从绑定入口新建 Beta 会话，已有会话仍按来源读取和操作。
- Beta 创建必须提交首条文本。Kit 先记录请求摘要，再用 Session 的 `metadata` 标记
  上游操作。回执未知时用列表只读对账。同一请求得到相同的会话，首轮继续用现有用量账本确认。
- 每个 Beta 会话最多有一个待确认发送。现有用量请求账本只存请求标识、发送前 Turn/Item
  水位和已确认的上游身份。已确认的用户 Item 在实时与历史均携带同一个客户端消息标识。
- Beta 会话沿用 Token 限额和本地删除确认，试点的成员与模版须关闭执行时长限额。
  附件、技能、审批、归档、产物和子 Agent 入口由会话能力控制。

## 理由与后果

持久化来源可以在同一目录中按会话选路和撤销新建试点。兼容 API 的空 `input` 创建实测拒绝，
首轮随创建提交。首轮及续聊的真实回显与累计 Token 均纳入真实环境验收。
Beta 的持久化历史用于恢复首轮和补齐断流，存储只保留运营元数据与幂等身份。

## 备选方案

全局更换上游地址无法保留旧会话路由，也无法处理 Beta 的不同历史和发送语义。

## 状态更新

有本机目录授权的新会话使用 `openai_hosted` 启用沙箱内置工具。Kit 在会话级 `agent.tools` 中追加
`local_` 别名，并保留可继承的已配置工具。Node 工作区包 `@openagentkit/local-tools` 继续按原名
执行目录授权、文件读取、搜索和版本校验写入。Server 按成员配置选择目录，核验会话注册名单并使用
`tool_result` 回填同一 Turn。已有托管会话沿用已登记的 `kit_local_` 别名。
旧无沙箱会话按原注册名称回填，包括 `read_local_file` 的纯文本合同。
数据库只持久保存调用标识，文件写入前先取得该标识的执行权。

本机 Shell 需要成员的 `bash: true` 授权、新建 Beta 会话时选定的目录和可用的宿主隔离机制。每条命令经成员确认后，可读写当前选中的目录，系统程序和运行库按需只读。审批绑定该次选择，清除选择或改选单文件后不能执行命令。

### 原生 MA 的本机工具

成员新建原生 MA 会话时，Kit 按 MA 的独立成员授权将函数声明合并到会话。MA 发出 `function_call` 后，Kit 复核待处理函数、成员和所选目录，按原 `call_id` 提交 `function_call_output`。写入和 Bash 沿用本机工具的执行、幂等与审批约束。已建会话继续按创建时记录的 API 和注册工具运行。
