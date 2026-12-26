# 测试与验收

本文说明仓库的测试分层、常用命令和真实 Cloud 验证规则。具体功能的验收用例随测试代码维护；
逐次验证证据放在 PR 描述或 CI artifact 中，不提交到仓库。

## 本机工具

运行 `pnpm --filter @openagentkit/local-tools test`、SDK 会话和服务端相关测试。用 `pnpm e2e`、`pnpm e2e:vue` 核验 CLI 连接、首发绑定、拒绝无写入、允许写入、全自动和断连。用 `pnpm build:desktop` 与桌面单测核验 IPC。打包后在仓库外安装 tgz，再从安装目录执行 `kit-local-tools --help` 和本机连接测试。

发布链路应验证 YAML 资源批次的 Plan、取消和显式确认。未确认不发创建请求。
在 SDK 执行创建 Agent 时，核对原有工具、指令及其他配置保持不变，`kit_local_catalog` 和 `kit_local_call` 各追加一次。
引用已有 Agent、使用历史版本和打开旧会话时，不为其补录或修改配置。验证只有入口、未连接或未启用时不执行本机操作。

真实验证沿用下文 Cloud 规则。通过 Kit 正常发布一个带唯一前缀的临时 Agent，无需手工声明两个 Function。
回读新 Agent 的工具配置，用发布版本分别在浏览器和桌面创建新会话，按[本地工具说明](local-tools.md)授权。
使用测试目录和无敏感数据的 MCP、Skill，核对 README 启动命令、搜索 TODO 后写入文件、失败测试分析、
MCP 标记及 Skill 引用与脚本标记。逐项核对本机副作用、确认次数、原调用与回填一一对应、最终回答和终态。
核对启用、调整、重连与断开全程没有写入远端工具配置。对缺少两个入口的 Agent，验证启用时明确提示且仍可普通聊天。清理临时会话并归档临时 Agent。

在专用工作空间显式开启 `KIT_LIVE=1 pnpm --filter @openagentpack/kit-server exec tsx tests/live/local-tools.ts` 可验证 Kit 发布时自动注册、远端版本回读、函数调用、员工权限、待办筛选、原线程回填及终态。此用例使用合成工具结果，真实宿主执行仍需按上文分别验收。

### 澄清卡片

真实 Cloud 验收使用同批次隔离 Agent 和员工会话。核对发布时声明、`function_call` 进入等待、刷新恢复、混合题与补充说明、部分提交确认、整组跳过、同会话另一页停止及下一轮继续。用 Provider 事件核对每个有效请求恰有一条对应输出，停止后的旧调用没有用户答案，且回填不会额外创建用户消息。React 与 Vue 均验证卡片和实际回填。

## 分层与职责

| 层 | 命令 | 覆盖 |
| --- | --- | --- |
| 仓库脚本 | `pnpm test:scripts` | 首次配置、既有 `.env` 不变、取消 / 并发保护、依赖构建与服务启动顺序、组件复制 |
| SDK 数据层 | `pnpm --filter @openagentkit/sdk test` | SSE 帧编解码、快照归并、`event_id` 去重、重连与 `after` 续传、工具审批、确认令牌 |
| 设备 SDK | `pnpm --filter @openagentkit/device-sdk test` | 公开入口、独立宿主委派声明、候选投影、成员客户端、Worker 隔离。构建顺序见[设备 SDK 与宿主接入](#设备-sdk-与宿主接入) |
| chat-ui | `pnpm --filter @openagentpack/kit-chat-ui test` | 消息渲染、执行过程、附件与快捷指令、审批交互、空态与禁用态 |
| chat-ui-vue | `pnpm --filter @openagentpack/kit-chat-ui-vue test` | 与 React 版对称的组件行为；L2 合同（testid / role / aria） |
| server | `pnpm --filter @openagentpack/kit-server test` | 实际 HTTP 监听、权限与身份、确认闸门、事件不落库、OpenAPI 一致性 |
| gateway 合同 | 同上（`tests/fixtures/`） | Provider HTTP/SSE 映射；Mock 与 SdkGateway 跑同一套契约 |
| Console | `pnpm --filter console test` | 管理客户端、导航、草稿所有权、资源表单与恢复 |
| Web | `pnpm --filter web test` | 配置、身份隔离、宿主适配及页面纯逻辑 |
| Web Vue | `pnpm --filter web-vue test` | Vue 版登录、身份生命周期与页面纯逻辑；共享体验类 E2E |
| 文档站 | `pnpm --filter storybook test` | 接口文档与 Skill 链接；页面内容/预览另由静态构建及浏览器验证 |
| 开发 Skill | `pnpm check:skills` / `pnpm typecheck:skills` / `pnpm test:skills` | 公开 API、生成漂移、示例编译、离线包、项目 copy-in 及浏览器边界 |
| web / console E2E | `pnpm e2e` | 对话、重连、归档/删除、附件、管理端 plan → 确认 → 执行 |
| 成员与管理员身份 E2E | `pnpm --filter web exec playwright test -c playwright.members.config.ts` | 员工登录、Console 绑定与解绑、管理员权限和旧管理主体迁移确认 |

> Provider HTTP/SSE 合同由 gateway 层 fixture 保护；上层 hooks 测试不重复断言同一份映射。

## 设备 SDK 与宿主接入

设备 SDK 与数据 SDK 独立构建，服务端依赖两者。普通数据 SDK 和 Skill 安装不需要设备包。
设备 SDK 独立生成客户端和 Worker，与页内本机工具包没有构建依赖。下面的测试使用本机隔离数据和模拟 Provider。

```bash
pnpm --filter @openagentkit/device-sdk build
pnpm --filter @openagentkit/device-sdk typecheck
pnpm --filter @openagentkit/device-sdk test
pnpm --filter @openagentkit/device-server build
pnpm --filter @openagentkit/device-server typecheck
pnpm --filter @openagentkit/device-server test
pnpm --filter @openagentkit/sdk build
pnpm --filter @openagentkit/sdk exec vitest run src/protocol/local-agent.test.ts
pnpm --filter @openagentpack/kit-server test
pnpm --filter @openagentkit/device-sdk build:example
node packages/device-sdk/examples/dist/device-worker-example.mjs --help
```


- [独立宿主委派](interfaces.md#独立宿主的本机-agent-委派)核对投影后的候选、原轮次、唯一待办及终态。只在 MA 实际看到多台可用设备且能判定唯一目标时统计多机首选率。把宿主预筛、默认执行器、专属词、歧义追问和未授权单列。无工具规划直派、原生 Function 回填和仅观察首选的实验分开记录。
- **独立安装**。按[设备 SDK 交接说明](../packages/device-sdk/README.md)打包。消费仓用项目内相对路径锁定版本化 tgz，
  核对锁文件完整性和六个入口（根、`/protocol`、`/routing`、`/channel`、`/client`、`/worker`）。
  Worker 不携带 Codex 启动逻辑或私有分片。缺少驱动须在配对前失败。验证自定义执行器 ID、配对交集和非法 ID。
  最后两条命令只检查[独立示例](../packages/device-sdk/examples/README.md)，示例文件不得出现在生产 tgz 中。
- **可选装配**。禁用时检查无可选包仍能启动、无设备路由和侧库。开启时缺包或重复占用目录必须失败。验证 15 个基本操作和另行注入应用的三个操作。应用未启用设备交换时该路径须拒绝调用。验证成员身份与设备身份不能串用，设备撤权后不得交出在途响应。两个开关状态分别验证基本文件、Shell、Skill/MCP、审批、关闭撤销与凭据隔离。
- **授权与恢复**。核对新建、续接、拒绝、撤权、开工前重领、开工后未知和原结果重交。
  同一作业不能重复开工。只读 Worker 在 ACK 前拒绝写入和无效目标，后续合法任务仍能领取。
  验签失败、回调重放或通知里的伪造状态不得导致开工。设备完成、MA 接收、会话终态和渠道送达分别回读。
- **宿主边界**。未注入路由策略时，多设备首次提交须指定目标。注入策略后检查越权候选、续接漂移、
  执行器替换和写权限扩大均被拒绝。Kit 侧用 `createDeviceHost` 核对成员、原会话、提交回执、恢复和预览。
  接力侧另验渠道策略、授权接手、发送审批和账本恢复。正文恰好以另一条触发词开头时，不能二次剥离前缀或改变执行器。
- **实测口径**。真实验证遵循下文 Cloud 规则，另核对配对范围、真实设备开工和原服务回执。
  [平台合同测试](../apps/server/tests/device-platform-contract.test.ts)只验证提案与现有队列、SDK 的衔接，
  不能当作百炼原生自托管队列或动态声明已上线的证据。

## 本地门禁

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm check:architecture
pnpm check:docs
pnpm check:no-inner-deps
pnpm gate          # 以上全部
pnpm verify:push   # pre-push hook 子集
```

文档站由 GitHub Actions 检查、构建并发布到 GitHub Pages，配置见[文档站部署说明](../apps/storybook/README.md#github-pages-部署)。
完整验收在本地执行 `pnpm gate` 与 `pnpm e2e`，结果记录在 PR 描述中。
本地 hook 可被 `--no-verify` 绕过。

### 环境与文档站准备

Node 与 pnpm 分别遵循根 `engines` 和 `packageManager`。检查实际 `core.hooksPath`，
不能把个人全局 hook 当作仓库检查；需要启用仓库 hook 时使用 `pnpm setup`。

干净安装后，文档站类型检查和链接测试依赖 `.source/server.ts`、本包 OpenAPI 输入及 Skill 下载准备。
缺失时执行已有生成入口，不手写空文件或修改测试规避：

```bash
pnpm --filter storybook exec fumadocs-mdx
pnpm --filter storybook prebuild
```

`prebuild` 同步服务端 OpenAPI、检查并准备 Skill 下载，以及构建 SDK / chat-ui 依赖；
`pnpm --filter storybook build` 生成静态 `out/` 和搜索索引。包、页数与版本以当前清单及产物为准，
不以旧 CI 子树、历史包名或固定页数作为验收条件。

Mock 端到端首次选择 Mock。已有 `.env.development` 时先确认 `KIT_GATEWAY=mock`。
涉及成员身份的回归使用已创建的 Kit 成员。验证企业登录时，先将测试成员与 Keycloak 用户绑定。
验证登录开关时复用同一数据库，让企业账号先产生会话和用量，关闭 Keycloak 后用原成员账密核对成员 ID、历史会话与已记账用量，
再开启企业登录复核原绑定。
开发全栈使用 `pnpm start:dev`。

```bash
pnpm start:dev
```

Playwright：

```bash
pnpm e2e
```

## 测试归属与保真

- 新增测试先写清保护的用户流程、业务不变量、模块/Provider 合同或历史缺陷。
- 通过公开接口或可观察结果验证；删除依赖实现步骤、与其他层重复的测试。
- 负向断言先证明目标路径可达：权限测试显示资源确实存在；异步 UI 测试等待初始化与事件处理完成。
- 闸门测试必须覆盖「无 confirmation token 被拒」与「有 token 通过」两条路径。
- 去重与重连覆盖历史分页和实时流交叉到达（`event_id` 重复），以及有效 `after` 续传和失效后重读历史。
- 静默断流与显式 `done` 是不同场景，不能用发送 `done` 的 mock 证明自然断流。

## 真实 Cloud（live）

- 默认读取仓库根 `.env.development`；`KIT_ENV=production` 时改读 `.env.production`。相对路径相对仓库根，非空文件值覆盖 shell，空值保留 shell。不复制旧 `.env`，不把文件值写回调用方的 `process.env`。不输出、不修改、不提交凭据；日志与错误消息中的 key 必须脱敏。
- 默认不运行，只在任务明确需要且显式设置 `KIT_LIVE=1` 时执行；后续接入 CI 时由受保护变量启用。
- 资源使用唯一前缀 `kit-live-<yyyymmddHHMM>-`，并写 metadata `{ "kit": "live-validation" }`。
- 结束后删除临时 Session；Agent 按 Provider 当前正式删除/归档合同清理。
  Environment 因引用关系拒绝删除时按正式协议归档；采用归档时在交付记录说明原因。
- 验证证据写 PR 描述或 CI artifact，包含命令、结果和脱敏后的关键字段；不提交真实资源 ID。

```bash
KIT_LIVE=1 pnpm --filter @openagentpack/kit-server exec tsx tests/live/smoke.ts
KIT_LIVE=1 KIT_ENV=production pnpm --filter @openagentpack/kit-server exec tsx tests/live/smoke.ts
```

## 文档与生成物

- `pnpm check:docs` 校验文档中的 `pnpm <script>` 存在、每个包有 `AGENTS.md`、
  `docs/interfaces.md` 的 ✅ 行与 `apps/server/openapi.json` 路径一致。
- `pnpm gen:openapi` 生成 OpenAPI 与 API 类型；`pnpm gen:skills` 生成 Skill 参考与示例。
- 构建产物、缓存与 `.scratch/` 不入库。

## 风险驱动验证

新增或修改测试前，明确它保护的用户流程、业务不变量、模块/Provider 合同、恢复路径或历史缺陷；
选择最少的代表性成功、拒绝、边界和失败场景。类型保证、简单透传和框架默认行为无需独立测试。

| 修改类型 | 最小验证与扩大条件 |
| --- | --- |
| 仅 AGENTS.md / 工程规范文字 | 检查路径、命令、权威归属、替代关系和冲突；运行 `pnpm check:docs`、`pnpm lint` 与 diff 检查。无运行时或站点内容变化时，无需重跑所有构建、浏览器与 Cloud |
| SDK / UI / 应用运行时代码 | 对应包类型检查与合同回归；公开 API、样式或交互变化再检查实际调用方、构建产物及相关 E2E |
| 接口 / Schema / Provider 合同 | 生成 OpenAPI 与 SDK 类型，校验接口表；在拥有映射的层覆盖代表性成功、拒绝及恢复场景 |
| Skill 源 / 生成器 / 公开示例 | 检查或重新生成产物，编译示例，选择生成、链接、打包或浏览器边界回归 |
| 架构、依赖配置或交付链路 | 检查依赖方向、工作区与任务图，按影响运行完整门禁或相应构建 |

表结构改动运行 `db:check`，核对从实体派生的结构、版本快照、迁移清单和逐条保存的历史，并验证三库产物可生成。
直接运行下面的 Vitest 用例前，用 `db:render` 准备本地生成文件。服务端的 `test` 入口包含这一步。
迁移用例 `apps/server/tests/database-migrations.test.ts` 覆盖三库直接注册实体类、空库按实体建表、带数据的历史升级、旧外部库
接续和 DDL 中途恢复。外部库用例用测试账号创建和清理独立的临时数据库。
存储改动使用 `apps/server/tests/database-backends.test.ts` 验证登录、实体读写与跨业务 Service 的事务回滚、
模版事务、会话索引、重复扣减、Logo 和资源发布。默认运行 SQLite。将 `KIT_TEST_MYSQL_URL` 和 `KIT_TEST_POSTGRES_URL`
分别指向专用 MySQL 8.4 和 PostgreSQL 测试库，可对同一流程运行三种后端。测试使用 Mock Provider，
会在指定数据库写入和保留测试记录。

员工智能体鉴权在强制模式覆盖个人和组权限合并、并发版本冲突、无权分页和直达访问、
空绑定历史、同 `slug` 重建、撤权关闭实时连接及 Provider 写入前复核。升级验证保留
045 的会话绑定和组关系。准备模式的兼容回归与强制模式的拒绝路径分别执行。
Console 列表行内配置授权、历史目录入口、React 与 Vue 只读展示及撤权断流由
`pnpm --filter web exec playwright test --config playwright.agent-access.config.ts` 验证。

```bash
pnpm --filter @openagentpack/kit-server db:check
pnpm --filter @openagentpack/kit-server db:render
pnpm --filter @openagentpack/kit-server exec vitest run tests/database-backends.test.ts tests/database-migrations.test.ts
```

生成物、lockfile 与构建缓存不计入手写文件规模；生产源码超过 800 行、测试或脚本超过 1000 行时，
按变化原因评估职责拆分，不机械切文件。规范维护不能通过删去有效合同来缩短入口文件。
记录真实执行的步骤和环境；取消、跳过或环境失败不计为通过，Mock / 离线结果不能替代 Cloud。
