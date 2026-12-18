# ADR-0036：终态会话消息写入本地 MongoDB 副本

状态更新（2026-12-18）：完整同步在发布末条前，把当时的事件编号指纹写入消息库。打开历史时，末条编号一致且已定稿之后，可见事件还要与该指纹一致；中间缺条、多条或没有指纹，就在本次请求内补同步。云端为空且已记下空编号时，副本里没有可见正文即对齐。

状态更新（2026-12-18）：`KIT_MONGODB_URL=off` 只关闭本地回写。员工主会话 `GET /events` 改为直接读 Provider 事件分页，`page_token` 与 `after_id` 原样透传；不入队、不补同步、不写 MongoDB，也不把正文退回关系库。已配置 MongoDB 时仍按下方现行方案读本地副本。本条替代 2026-12-11 状态更新里「off 时打开员工历史返回错误」的约定。

状态更新（2026-12-15）：删除会话会先封印（写封印行并标 `isDeleted`），迟到写入不得清掉删除标记。删缺仍可同 eventId 复活。删除远端前在 `preparing`/`captured` 阶段允许同步收齐正文；仅 `deleting`/`uncertain` 跳过任务。任务正文写入、删缺与发布末条前校验 `generation` 租约。无 Provider ID 的事件按绝对次序生成可区分合成编号；末条为合成编号时历史不对齐、需重新核对。

状态更新（2026-12-15）：MongoDB 会话正文改为逻辑删除。删缺与删除会话只写 `isDeleted: true`，不物理删文档；历史分页与对齐只读未删除行。同 eventId 再次写入会置回 `isDeleted: false` 复活。关系库会话行仍物理删除；Mongo 逻辑删除失败则关系库不动。

状态更新（2026-12-11）：现行方案以本条为准，下方历史状态更新与早期「决策」正文仅作背景。消息正文存 MongoDB 集合 `kit_session_messages`（`sessionId`+`ordinal` / `sessionId`+`eventId` 唯一）。`KIT_MONGODB_URL` 必须带数据库名，缺省 `mongodb://127.0.0.1:27017/kit`；`off` 时服务可启动，打开员工历史返回错误，正文不写回关系库。单条上限落在 MongoDB 单文档 16MiB 之内（实现 15MB），超限不截断。关系库只留 `kit_session_message_jobs` 与会话上的 `messages_synced_event_id`。缺省 `KIT_SESSION_MESSAGE_SYNC_MODE=stream`：本地 SSE proxy 在主会话离开 `running` 进入 idle（非 `requires_action`）或 failed 后封存代号并入队；删除/终止走 `onSessionRemoved`。`webhook` 须显式选择且配置 `KIT_WEBHOOK_PUBLIC_URL`。打开员工历史第一页向云上倒序取最后一条，与已同步编号比较；对齐且已定稿则读 MongoDB，否则同请求内补同步（固定 3 次）。子线程、管理端调试、水合、对账和审批仍读 Provider，不读该集合。删除会话先逻辑删除 MongoDB 正文再删关系库会话行。

状态更新（2026-12-10）：消息正文改存 MongoDB，放弃表格存储与 OTS 草案。

状态更新（2026-12-10）：打开历史的第一页改为向云上要当前最后一条，与 `messages_synced_event_id` 比较后决定读本地或补同步。

状态更新（2026-12-10）：方案 A（stream）已接上并改为缺省；webhook 须显式选择。

状态更新（2026-12-10）：曾草案改存表格存储（OTS）；已被上方 MongoDB 现行方案替代。

状态更新（2026-12-07）：本地副本有两个写入入口。终态回调只入队，调度器在后台写入本地正文。浏览器 `GET /events` 固定读这份正文。

状态更新（2026-12-01）：回调公网地址只认 `KIT_WEBHOOK_PUBLIC_URL`。管理端不能改写。签名密钥仍只进数据目录。
`KIT_PUBLIC_BASE_URL` 继续只覆盖前端 `apiBaseUrl`。

## 背景

聊天正文一直以云上为原件。打开对话走实时流，Kit 数据库只存会话目录。企业希望终态之后的消息能留在自己的库里。百炼 Webhook 只通知会话结束，正文要再调用列出事件的接口获取；内网部署往往没有公网回调，因此还需要本地 SSE proxy 入队。

## 决策

1. 缺省 `KIT_SESSION_MESSAGE_SYNC_MODE=stream`。本地实时流看见主会话从 `running` 进入 `idle`（停止原因不是 `requires_action`）或 `failed` 时，封存代号后入队；删除或终止走单独回调。`webhook` 必须显式选择，并且要有 `KIT_WEBHOOK_PUBLIC_URL`。
2. 回调或 SSE 入队后立刻回复/继续推流。调度器分页拉取列出事件的结果，按消息写入 MongoDB。已有 `event_id` 覆盖原序号，新消息序号取当前最大值加一。
3. 按列出顺序保存接口返回的每一项，包括 `session_status`、`reasoning` 和 `error`，并保留原始事件以便还原成 `SessionEvent`。写入前去掉服务端 API Key。超限的一行不写、不截断，任务标失败。实时流、水合、对账、工具审批、子线程与管理端调试仍读云上。只有整段从第一页拉完且当时最后一条已定稿，才写下 `messages_synced_event_id`。
4. 删除会话时先逻辑删除 MongoDB 上该会话的正文（写 `isDeleted: true`），再删关系库里的 `kit_sessions`。MongoDB 标记失败则关系库不动。

## 理由

通知包里没有正文，也不能在回调时限内拉完一个大会话。任务表把门铃和写入分开。内网缺省走 stream，避免没有公网地址的安装空转；公网部署可显式改 webhook。正文进文档库，关系库备份不再包含大会话正文。

## 后果

- 这一份是终态副本，不替代云上原件，也不加快正在进行的对话。
- MongoDB 副本包含消息正文。关系库备份不再包含正文。日志、错误和审计不能写入正文或签名密钥。
- 已配置 MongoDB 时，员工主会话 `GET /events` 读该副本：末尾编号对齐则直接分页，否则在本次请求内补同步，失败返回错误。`KIT_MONGODB_URL=off` 时同一接口直接读 Provider，不写本地。实时流与管理端调试历史不读该副本。

## 备选方案

- 每次打开对话都把正文写入本地缓存：实时流和终态副本会缠在一起，本 ADR 不采用。
- 在回调请求里同步拉完全部消息：大会话会超时。
- 继续把正文放在关系库宽行：单条与单会话体积会继续顶穿 SQLite / MySQL / PostgreSQL 行限制。
