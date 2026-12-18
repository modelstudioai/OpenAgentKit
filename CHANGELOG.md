# 更新日志

变更分类参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

[README](README.md)

## 2026-12-15 · 支持会话消息正文本地回写

### 新增

- 主会话终态后，可将消息正文回写到本地库。正文存 MongoDB，关系库只保留同步任务与会话上的同步代号。
- 提供两种同步方式：缺省 `stream`，由本地 SSE 在主会话结束后入队；需要公网回调时可改用 `webhook`，并配置 `KIT_WEBHOOK_PUBLIC_URL`。
- 员工打开主会话历史时优先读取本地副本；与云上末条未对齐时，在本次请求内补同步。`KIT_MONGODB_URL` 缺省连接本机 MongoDB，未设置时启动日志会提示；设为 `off` 时不回写正文，员工历史直接读云端。

### 内部

- 新增 [ADR-0036](docs/adr/0036-session-message-store.md)。

## 2026-12-14 · 优化员工端登录与智能体广场，支持 Web 独立构建

### 新增

- React 和 Vue 员工登录页支持显示或隐藏密码。密码登录失败后保留用户名，清空密码并恢复隐藏状态。
- 在仓库根目录运行 `pnpm dev:web` 可单独启动 Web 开发服务，`pnpm build:web` 可构建 Web 及其工作区依赖。默认产物文件名包含内容哈希，设置 `KIT_WEB_NO_HASH=1` 可生成固定文件名。
- 设置 `KIT_WEB_PROXY_DEBUG=1` 后，Web 开发服务会监听源码变化并重新构建，通过 `/dist/` 提供固定文件名的产物。跨域调试时可用 `KIT_WEB_DEV_CORS_ORIGIN` 指定可信页面来源。

### 变更

- 调整 React 登录页的桌面双栏布局。React 和 Vue 的语言切换入口固定在右上角，登录表单独立滚动，避免手机键盘弹出后遮挡密码显隐按钮。
- 中文「Agent 广场」更名为「智能体广场」，同步更新搜索框的无障碍名称。未配置开场白时，React 和 Vue 使用相同的中英文对话欢迎语。

### 内部

- 补充移动端密码显隐、广场导航和中英文欢迎语的浏览器回归测试。新增首页空目录用例，验证未选择智能体时草稿可编辑、发送按钮提示可见，按回车不会创建会话。

## 2026-12-11 · 更新员工端体验与 Chat UI

### 新增

- React 和 Vue 员工端的新任务页支持搜索智能体、选用快捷提示和上传附件。选择智能体前即可编辑草稿。
- 对话输入框新增添加菜单，可插入技能和 MCP 标记。MCP 的 `@name` 标记随正文发送，由模型决定是否调用。
- React 员工端新增 HTML 产物预览面板，支持在预览和源码间切换、复制源码和下载文件。
- React 组件包新增资源面板、模型选择器和级联菜单，并提供百炼主题 `theme-bailian.css` 和预编译样式 `index.css`。

### 变更

- 更新员工端登录页、会话侧栏、智能体广场和浏览器标签页图标。广场采用精选卡片和分类网格，卡片展示近 30 天调用次数。
- 默认首页改为新任务页，广场、用量和会话使用路径路由。旧查询深链会自动转换为路径形式。静态托管需将应用路径回退到 `index.html`。**(BREAKING)**
- 会话侧栏增加历史搜索弹窗，可找到尚未加载到侧栏的会话。会话目录会刷新等待审批及恢复执行的会话状态。

### 已移除

- React 和 Vue 组件包移除 `Toast` 导出。React 使用 `message` 和 `MessageViewport` 展示轻提示，使用 `useNotifications` 和 `NotificationViewport` 展示通知。Vue 改用 `useToasts` 与 `ToastViewport`。**(BREAKING)**

### 修复

- 创建会话或发送首条消息失败时保留草稿，可直接从聊天输入框重试。在上一条消息发送期间输入的新草稿会保留，待发送附件按会话和智能体隔离。
- 智能体目录为空时，选择器可打开并展示空态。窗口聚焦触发后台刷新时保留当前列表，无需重新显示首屏骨架。
- 员工端企业登录固定回跳到网页根路径 `/`。登录后恢复原会话地址及 `?api=` 参数。
- 在普通文本末尾通过菜单插入技能时补上分隔空格，确保技能随消息发送。
- 切换会话时关闭原 HTML 产物预览并取消未完成的读取。文件下载遇到上游 401 时返回 502 `provider_error`，体验页保留登录状态及当前会话的草稿。

### 内部

- 更新 Storybook 预览和组件 Skill 示例，补齐公开 API 覆盖及组件源码复制依赖。会话目录文档按 `groups` 和 `recent` 接口更新。

## 2026-12-11 · 支持关闭企业登录并新增项目配置

### 新增

- Kit Server 默认同时提供 Keycloak 企业登录和 Kit 账密登录。设置 `KIT_SSO_ENABLED=false` 后可省略 Keycloak 配置，员工使用 Kit 账密登录，Console 使用管理员令牌，开发启动跳过 Keycloak 和 Java 准备。
- 仓库根目录新增 `kit.config.ts`，通过 `defaults`、`development` 和 `production` 配置 Provider 模式、企业登录、端口和存储等项目设置。

### 变更

- 关闭企业登录后，`GET /api/config` 返回 `auth.mode=member`。关闭期间，企业登录签发的会话无法访问业务接口。成员、企业绑定、历史会话和用量保留。
- 旧变量 `KIT_KEYCLOAK_ENABLED` 继续有效，同一配置来源优先读取非空的 `KIT_SSO_ENABLED`。需要继续使用企业登录的部署，升级前在原配置来源用 `KIT_SSO_ENABLED=true` 覆盖遗留的 `KIT_KEYCLOAK_ENABLED=false`。
- 先升级只接受 `auth.mode=oidc` 的 React Web / H5 和 Vue 体验页，以及内置旧 React 体验页的 Windows 与 macOS 桌面包。保持 SSO 开启，用管理员令牌调用 `GET /api/admin/identity`。确认返回 HTTP 200 且 `data.role=admin` 后再关闭 SSO。 [服务端升级步骤](./apps/server/README.md#关闭企业登录前升级客户端)

### 已移除

- 移除仓库根目录的 `pnpm dev`，本地开发统一使用 `pnpm start:dev`。**(BREAKING)**

### 修复

- 模式文件、shell 和平台环境均未提供有效值时，对应配置回落到 `kit.config.ts`，包括平台注入空值的情况。
- 生产启动时，SSO 已关闭且缺少有效的管理员令牌会报错退出。

### 内部

- Playwright 将 React、Console 和 Vue 的 Vite 代理显式指向测试服务端端口，避免受项目端口设置影响。

## 2026-12-08 · 员工智能体权限与用户组管理

### 新增

- 支持按员工或用户组授予智能体的「只读」和「可使用」权限。服务端在读取目录、会话、附件和产物时校验权限，在发送消息和处理工具审批前复核。
- Console 增加用户组和组员管理，并在智能体列表提供「权限管理」入口。

### 变更

- 存量部署升级时，先设 `KIT_AGENT_ACCESS_MODE=prepare`，按 `catalog_entry_id` 补齐并核对授权。确认覆盖后切换到 `enforced`。

## 2026-12-06 · 迁移 NestJS 服务端并完善 Keycloak 登录

### 新增

- 员工首次企业登录可绑定已有 Kit 账号或创建仅支持 SSO 的账号。
- Console 支持按 Keycloak 管理员组登录并复核组成员资格。成员管理新增旧管理员令牌的数据归属迁移预览和确认。

### 变更

- Kit Server 迁移到 NestJS 和 TypeORM。SQLite、MySQL 和 PostgreSQL 共用实体定义，空库按实体建表，存量库通过增量迁移升级。SQLite 重建账户表时保留既有视图和触发器。
- 员工端和 Console 改由服务端机密客户端换票，支持 PAR，浏览器使用 Kit HttpOnly Cookie。

### 已移除

- Console 移除拓展分组和评测页面。

## 2026-12-06 · 修复远端会话缺失时的归档和删除

### 变更

- React 和 Vue 在浏览器窗口重新聚焦时刷新目录。后台任务累计执行超过 5 分钟且正常结束时发送完成通知，审批等待和重新调度期间暂停计时。

### 修复

- 归档和删除校验确认计划对应的目标会话。操作返回 404 时，先通过会话详情核实远端确已不存在，再清理本地索引，保留成员归属和已记账用量。

## 2026-12-04 · 打包 Electron 桌面端并发布安装包

### 新增

- Electron 桌面壳内置员工端 Web，企业登录固定回跳到 `http://127.0.0.1:47321/`。
- 发布产物包括 Windows x64 exe、Mac Intel dmg、Mac M 系列 dmg 和 `SHA256SUMS`。macOS 安装盘内的「隐私与安全性」网址文件可直接打开系统设置。

### 变更

- 开发从 `.env.development` 读取 `KIT_DESKTOP_SERVER_URL`，本地打包读取 `.env.production`，GitHub 发布读取仓库变量并将地址写入安装包。未设置时连接 `http://127.0.0.1:8787`。
- `main` 发布正式版，版本取自 `apps/desktop/package.json`，同版本已有完整产物时须提高版本号。其他分支发布 channel 预览版，版本包含频道名、提交哈希和 UTC 分钟，各频道单独生成 Release。

## 2026-12-01 · 支持从指定分支打包频道预览版

### 变更

- 调整 GitHub Actions 的手动发版入口。频道模式可选择要打包的分支并填写频道名。正式版仍从 `main` 发布，选错分支时报错。

### 已移除

- 移除工作流中手动填写服务端地址的输入项。

### 内部

- 将桌面打包输出目录加入 Git 忽略。

## 2026-12-01 · 新增桌面端手动发布工作流

### 内部

- 在 `main` 新增可手动触发的 GitHub Actions `Publish` 工作流，定义正式版和频道预览模式，以及 Windows 和 macOS 打包、生成校验和与上传 GitHub Release 的步骤。

## 2026-12-01 · 同时启用员工密码和企业登录

### 变更

- React 和 Vue 员工端同时提供 Kit 账号密码和企业 SSO 登录。已绑定员工用任一方式均可访问同一个 Kit 账号，服务端校验有效成员身份。
- 原本采用匿名或仅密码登录的实例升级前需配置 Keycloak。生产环境缺少 `KIT_OIDC_ISSUER`、`KIT_OIDC_CLIENT_ID` 或 `KIT_OIDC_AUDIENCE` 时，服务端拒绝启动。 **(BREAKING)**

## 2026-12-01 · 将用量汇总和趋势迁移到 Provider API

### 变更

- 用量汇总和趋势接入 Provider usage API，按本地目录条目归属。模版「全部」汇总按条目求和，并保留未知指标与已删除会话的历史用量。
- 同一远端 Agent 由一个目录条目独占，模版选择器将已占用的 Agent 标为不可选。

## 2026-12-01 · 拆分开发和生产环境配置

### 变更

- 本地开发读取 `.env.development`，仓库内生产启动读取 `.env.production`，独立服务端发行包使用部署环境。 **(BREAKING)**
- 开发启动可从旧 `.env` 复制缺失的模式文件，保留已有配置。生产启动要求先准备 `.env.production`。

## 2026-11-30 · 修复智能体发布重试和创建页操作区

### 变更

- 将创建智能体和预览调试的主操作固定在页脚，长表单滚动时仍可操作。

### 修复

- 发布结果待核对时保留原批次的 YAML、SDK state 和执行结果。确认可以重试后，新一轮发布使用独立批次并重新生成待确认计划。

## 2026-11-25 · 接入 Keycloak 员工单点登录

### 新增

- React 和 Vue 体验页使用 Keycloak OIDC 授权码与 PKCE S256 登录，服务端将企业身份映射到 Kit 成员。Console 支持创建成员时绑定企业账号，也可管理已有成员的绑定。
- macOS 和 Linux 的开发入口可准备本地 Keycloak，新增 `kit-keycloak` 接入 Skill。

## 2026-11-25 · 新增 Vue 3 体验页和组件库

### 新增

- 新增 Vue 3 体验页、`@openagentpack/kit-chat-ui-vue` 和 SDK Vue hooks。Vue 参考实现覆盖登录、会话搜索、附件、产物、多 Agent 和工具审批。
- 增加 Vue 组件复制和 Skill 示例，以 React 与 Vue 的端到端用例核对共有交互。

## 2026-11-25 · 支持中英文切换和后台回复通知

### 新增

- React 体验页和 Console 支持中英文切换。Chat UI 词典随组件复制，SDK 提供本地化错误和计划摘要。
- 员工端可在后台回复完成后发送浏览器通知。

## 2026-11-25 · 支持组件与 SDK 源码复制并重组文档站

### 新增

- 组件复制支持将组件、示例、所需 SDK 源码及依赖带入目标项目。

### 变更

- 按使用场景重组文档站组件目录，补充智能体广场、资源面板和工具审批演示。

## 2026-11-23 · 拆分会话历史与实时订阅并升级协议至 v3

### 变更

- 员工会话和 Console 调试会话通过 `/events` 分页读取历史，通过 `/stream` 接收实时事件。SDK 按 `event_id` 合并事件，有效的 `after` 游标可续传，游标失效时重读历史。
- 使用 v2 组合 SSE 的部署需同步升级服务端、SDK 和前端，改用独立的 `/events` 请求读取历史。 **(BREAKING)**

## 2026-11-20 · 新增三库接入 Skill

### 新增

- 新增 `kit-database` Skill 和文档站下载入口，覆盖 SQLite、MySQL 与 PostgreSQL 的连接配置、启动迁移和验证。

### 已移除

- Skill 生成和打包移除 `agents/openai.yaml` 客户端配置。

## 2026-11-19 · 按需生成数据库迁移产物

### 内部

- 通过 `db:render` 按需生成 SQLite、MySQL 与 PostgreSQL 的迁移 SQL 和结构快照，服务端构建将所需迁移产物打入发行包。
- `db:check` 校验共享定义、迁移清单和登记版本。

## 2026-11-19 · 拆分 SQLite 迁移并统一三库结构定义

### 新增

- 新增 MySQL 和 PostgreSQL 存储适配，三库共用结构定义和历史迁移清单。

### 内部

- 将 SQLite 的 36 条历史迁移拆为独立文件，存量库沿用原有迁移 ID 和顺序。

## 2026-11-19 · 统一 OpenAgentKit 品牌和 SDK 包名

### 变更

- 将对外品牌和根工作区名统一为 OpenAgentKit，SDK 更名为 `@openagentkit/sdk`。同步更新导入路径、OpenAPI 标题和文档站地址。 **(BREAKING)**
- 数据库迁移更新系统默认品牌，保留管理员自定义的名称和 Logo。

## 2026-11-17 · 将文档站部署到 GitHub Pages

### 新增

- 通过 GitHub Actions 从 `main` 发布文档站，适配 GitHub Pages 项目子路径下的导航、资源链接和组件预览。

## 2026-11-17 · 新增首次启动引导和三栏会话示例

### 新增

- 新增一键启动和首次配置向导，可选择 Mock 或真实百炼。真实百炼支持配置 Workspace ID 或 Base URL。

### 变更

- 将开发 Skill 本地化为中文，补齐含会话列表和 Agent 信息的三栏示例，新建会话后刷新侧栏。补充在已有会话中挂载附件的说明。
