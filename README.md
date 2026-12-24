# OpenAgentKit

**OpenAgentKit 是面向百炼 Managed Agent 的应用开发与交付套件。**
它提供可自托管的体验页、管理端和服务端，也提供可按需复用的对话组件、会话运行时、React hooks
与开发 Skill，帮助团队把云端 Agent 接到实际产品中。

[![Deploy docs](https://github.com/modelstudioai/OpenAgentKit/actions/workflows/docs.yml/badge.svg)](https://github.com/modelstudioai/OpenAgentKit/actions/workflows/docs.yml)
[在线文档](https://modelstudioai.github.io/OpenAgentKit/) ·
[快速开始](https://modelstudioai.github.io/OpenAgentKit/docs/quickstart/) ·
[组件预览](https://modelstudioai.github.io/OpenAgentKit/docs/components/)

团队可以直接搭建自己的 Agent 应用，也可以在已有业务系统中逐步引入所需能力，适用于团队助手门户、
业务工作台中的智能助手，以及需要展示工具执行、人工审批和文件交付的对话场景。

## 背景

一个能在云端运行的 Agent，要真正进入业务，还需要一套让用户发现、使用和持续管理它的产品界面。

例如，团队已经在百炼配置好了一个报告助手，希望成员登录后就能上传资料、查看生成过程、确认工具操作，
再下载报告。开发者需要衔接的环节包括：流式消息与历史会话、附件与文件结果、工具审批、
多 Agent 协作展示，以及账号、用量和部署。它们共同决定了 Agent 能否成为日常可用的业务工具。

## 做了什么

### 提供两条接入路径

| 使用方式 | 交付内容 | 如何开始 |
| --- | --- | --- |
| 搭建完整应用 | 体验页、管理端、Kit Server 与示例 | 配置服务，导入或创建 Agent，调试并上架，向成员开放使用 |
| 集成到已有系统 | UI 组件、会话运行时、React hooks 与开发 Skill | 复用完整对话界面，或按需组合组件，通过适配层连接现有百炼后端 |

这两条路径复用同一套会话契约与展示能力。团队可以先运行完整应用验证流程，
再根据业务需要定制界面或替换后端接入。

### 从 Agent 配置到成员使用

完整应用围绕「配置 → 预览调试 → 保存与上架 → 成员使用 → 用量管理」组织。

管理员可以导入已有 Agent 的指定版本，配置展示名称、分类、开场白和示例问题，再选择环境、文件、
记忆库与密钥库等运行资源。「导入预设包」还可以发现所选 Agent 关联的可用运行资源，
由管理员查看并选择后带入当前配置。

已有远端配置可以直接复用；新增或修改资源时，通过 YAML 资源批次查看变更计划，显式确认后再发布。
上架前可在管理端预览对话与执行结果；上架后，成员从体验页广场进入使用。
发布负责让资源配置在百炼生效，上架负责开放体验入口，下架会保留云端 Agent 与已有成员会话。

通过 Kit 新建并发布 Agent 时，系统自动注册两个[本地工具入口](./docs/local-tools.md)，保留原有工具和指令。
成员需在当前会话中连接电脑、选择工具并启用，Agent 才能调用这些工具。已有 Agent、版本和会话不会自动升级。

| 能力 | 用户可以完成的工作 |
| --- | --- |
| 发现与会话管理 | 在广场搜索、按分类选择 Agent；从最近会话或 Agent 分组继续工作，重命名、归档或删除会话 |
| 流式对话与执行过程 | 逐步查看回答、思考内容和工具调用；停止当前执行，断线后恢复订阅与历史 |
| 人工审批与多 Agent 协作 | 审阅待执行工具的名称和参数，逐项允许或拒绝；展开子 Agent 卡片查看任务与执行记录 |
| [本地工具](./docs/local-tools.md) | 从桌面端或 WebUI 配合 CLI，按会话授权百炼 Managed Agent 使用本机文件、终端、MCP 和 Skill |
| 附件、文件结果与技能 | 在新会话或已有会话中挂载输入附件；按文件类型预览或下载结果；用 `/` 选择当前 Agent 已绑定的技能 |
| 成员与用量管理 | 管理员创建成员账号；会话、上传文件和用量按成员隔离；查看成员、Agent 与会话维度统计，设置日度、月度 Token 和执行时长限额 |

新会话创建时绑定输入附件；已有会话发送新附件时，将附件挂载到当前会话。
技能选择表达本轮使用意图，执行结果以 Agent 实际返回为准。
用量统计用于使用分析和限额管理，计量口径与最终云服务账单分别核算；
达到限额后拦截后续发送，不会强制停止正在执行的一轮。

### 按需复用组件与会话能力

已有产品可以只引入展示组件，也可以连同会话状态管理一起接入。

| 交付部分 | 主要内容 | 适用任务 |
| --- | --- | --- |
| UI 组件 `@openagentpack/kit-chat-ui` | Chat、Message、Sender、Attachments、FileCard、ToolApprovalCard 等 | 组合对话、输入、附件、文件和审批界面；支持将组件及声明依赖复制到业务项目中修改 |
| 会话运行时 `@openagentkit/sdk` 的功能入口 | 流解析、请求、后端适配、消息状态、重连与会话动作 | 接入既有后端，管理流式数据与会话交互；非 React 应用可直接订阅会话状态 |
| React hooks `@openagentkit/sdk/<功能>/hooks` | `useChat`、`useSessions`、`useAgentCatalog` 等 | 将连接、消息、发送、停止与审批绑定到 React 页面 |
| 开发 Skill | `kit-components`、`use-kit-chat`、`kit-chat-provider`、`kit-database`、`kit-keycloak` | 指导 coding agent 组合组件、管理会话、接入对话后端、配置数据库和企业登录。三个对话 Skill 的离线包支持将组件、示例和 Kit SDK 源码复制到业务项目 |

SDK 按功能导入，例如 `@openagentkit/sdk/chat`、`@openagentkit/sdk/chat/hooks`
与 `@openagentkit/sdk/sessions/hooks`，不提供根聚合入口。
Kit Context 由 `@openagentkit/sdk/providers/kit/react` 提供。

开发 Skill 在写代码时提供指导；对话输入框里的技能选择用于向云端 Agent 表达使用意图，
两者分别服务开发过程与业务执行。可直接浏览 [`assets/skills/`](./assets/skills)，
接入说明见[开发 Skill 文档](./apps/storybook/content/docs/skill/index.mdx)。

组件复制工具、组件交互预览、接口文档和示例共同提供接入参考。项目还提供 Skill 效果评测工具，
支持通过测试案例、断言、报告与版本差异检查评估技能迭代效果。

## 界面预览

| 体验页广场 | 对话、执行过程与工具审批 |
| --- | --- |
| <img src="./apps/storybook/public/shots/local-demo/09-web-plaza.png" alt="体验页广场" width="100%" /> | <img src="./apps/storybook/public/shots/local-demo/13-tool-approval.png" alt="对话与工具审批" width="100%" /> |

## 架构设计

![OpenAgentKit 核心功能架构](./docs/images/managed-agent-architecture.svg)

### 应用界面、业务服务与云端执行分层

完整应用的主要调用关系如下：

```mermaid
flowchart LR
  Member[成员] --> Web[体验页 Web / H5]
  Member --> Desktop[桌面壳]
  Admin[管理员] --> Console[管理端]
  Web -->|会话、消息流、文件与审批| Server[Kit Server]
  Desktop -->|同一套会话接口，地址在构建时写入| Server
  Console -->|配置、调试、发布与上下架| Server
  Server --> SDK[OpenAgentPack SDK]
  SDK --> MA[百炼 Managed Agent]
```

Kit 部署在团队自己的环境中，提供应用界面、身份与运营管理。百炼承载推理和云端工具，
已授权的本地工具由用户电脑执行，调用结果通过当前会话回填。
体验页与管理端可以作为静态资源部署，通过 `/api/config` 注入的 `apiBaseUrl` 连接 Kit Server，
支持前后端分开部署。桌面壳打开客户部署的员工 HTTPS 站点，地址在打包时写入。
服务端、管理端和数据库不进安装包。

| 层次 | 职责 |
| --- | --- |
| 组件与页面 | 提供成员体验与管理入口，展示消息、工具、子 Agent 和文件，通过 hooks 与回调连接业务动作 |
| 会话运行时 | 将事件整理为消息与执行状态，处理历史、实时更新、断线恢复和交互编排 |
| Kit Server | 校验应用身份与会话归属，处理配置发布、文件代理、用量限额和操作记录，通过 SDK 接入百炼 |
| 百炼 Managed Agent | 承载 Agent 运行，提供会话、事件、工具执行与文件结果 |

### 用稳定的契约连接界面与后端

前端数据接入按四层组织，各层都有独立入口：

| 层次 | 处理什么 | 对开发者的作用 |
| --- | --- | --- |
| Stream | 将字节流解码、切分为原始 SSE 帧 | 复用流读取与取消能力 |
| Request | HTTP 请求、身份头、响应与错误 | 统一应用的请求方式 |
| Provider | 将后端接口和事件接入会话合同，提供事件到消息的转换规则 | 连接默认 Kit Server 或自建百炼后端 |
| Chat | 持有事件快照与消息状态，编排重连、发送、停止和审批 | 通过 Controller 或 `useChat` 驱动页面 |

上游 `@openagentpack/sdk` 负责百炼 API 接入与事件规范化；本仓库的 `@openagentkit/sdk`
复用上游的 `SessionEvent` 契约，将事件快照转为可展示的消息、工具状态和文件信息。
历史与实时流进入同一条处理链路，同一事件的后续快照会更新对应展示，UI 使用稳定的消息分片标识。

采用 Kit Server 时可复用仓库的 Provider 接入；已有后端时，可以实现 `ChatProvider`，
也可以使用 `@openagentkit/sdk/providers/bailian` 的 `createBailianChatProvider`
接入自建后端转发的百炼原始 SSE，Provider 凭据仍保留在服务端。
业务方可保留自己的身份、会话目录与文件接口。完整会话接入需要明确的订阅就绪、历史恢复、发送、
中断和审批，详见[架构](./docs/architecture.md)与[协议](./docs/protocol.md)。

### 仓库组成

| 层 | 包 | 职责 |
| --- | --- | --- |
| 契约 | `@openagentkit/sdk/protocol` | SDK 子入口：同构事件、SSE 帧、错误模型与 API schema |
| SDK | `@openagentkit/sdk` 的功能入口 | 按功能提供请求、Provider、聊天、会话、文件、认证和用量；React 通过各功能 `/hooks` 可选接入，Kit Context 在 `/providers/kit/react`，通用屏幕判断在 `/hooks`；管理业务归 Console |
| UI 组件 | `@openagentpack/kit-chat-ui` | copy-in Chat 产品 UI（Radix + Tailwind v4） |
| 服务端 | `@openagentpack/kit-server` | NestJS 应用工厂，提供数据面 `/api/kit/*` 和控制面 `/api/admin/*` |

组件复制与组件目录命令位于 `scripts/kit/`，在仓库根目录通过
`pnpm kit:add <component> --dir <project>`、`pnpm catalog:list` 调用。

应用：`apps/web`（体验页）、`apps/web-vue`（体验页的 Vue 平行实现，不进发布产物）、`apps/console`（管理端）、`apps/server`（服务端）、`apps/desktop`（Electron 用户端，套体验页静态产物）。

### 目录结构

```text
OpenAgentKit/
├── apps/                       # 可运行应用
│   ├── web/                    # Web / H5 体验页
│   ├── web-vue/                # 体验页的 Vue 平行实现，不进发布产物
│   ├── console/                # 管理端
│   ├── server/                 # Kit Server
│   ├── desktop/                # Electron 用户端与本机工具宿主
│   └── storybook/              # Fumadocs 文档站
├── packages/                   # 功能包
│   ├── sdk/                    # 会话运行时、协议、后端适配与 React hooks
│   ├── chat-ui/                # 对话与交互组件
│   ├── chat-ui-vue/            # chat-ui 的 Vue 3 平行实现
│   ├── local-tools/            # 本地工具运行时与独立 CLI
│   └── eval/                   # Skill 效果评测工具
├── assets/
│   └── skills/                 # 生成的开发 Skill，供 coding agent 使用
├── scripts/
│   ├── kit/                    # 组件复制与组件目录命令
│   ├── skills/                 # 开发 Skill 源码、生成与打包脚本
│   ├── start.mjs               # 开发引导与生产启动
│   ├── dev.mjs                 # 本地开发启动入口
│   └── desktop-release.mjs     # 桌面正式版与 channel 的版本、地址和 GitHub Release
├── docs/                       # 项目设计与开发文档
│   ├── adr/                    # 架构决策记录
│   ├── images/                 # README 等文档使用的图片
│   └── research/               # 上游调研与技术证据
├── .githooks/                  # Git 提交与推送检查
├── .env.example                # 配置模板，启动时不读取；复制为 .env.development 或 .env.production
├── kit.config.ts                # 项目默认值与开发、生产覆盖，可纳入版本控制
├── AGENTS.md                   # 仓库开发规则入口
├── package.json                # 根依赖与常用命令
└── pnpm-workspace.yaml         # 工作区配置
```

上游 SDK 使用 npm 发布的 beta 版 `@openagentpack/sdk@0.12.0-beta-1f9898c-05920099-20261222`，由精确版本与
`pnpm-lock.yaml` integrity 锁定。

## 文档

- [在线文档站](https://modelstudioai.github.io/OpenAgentKit/)：用户文档、组件预览、SDK 接入与 API 参考。
- [使用文档](./apps/storybook/README.md)：快速开始、本地 Demo、核心概念、SDK、组件、API 与开发 Skill。
- [工程文档](./docs/README.md)：架构、目录、接口、协议、测试与 ADR。
- 核心参考：[架构](./docs/architecture.md)、[配置文件](./docs/configuration.md)、[接口](./docs/interfaces.md)、[协议](./docs/protocol.md)、
  [测试与验收](./docs/validation.md)。
- [贡献指南](./apps/storybook/content/docs/contributing.mdx) 与 [仓库开发规则](./AGENTS.md)。

## 优势

### 覆盖完整交付链路

从管理员准备 Agent，到成员使用，再到用量与限额管理，项目提供相互衔接的应用流程。
团队可以在可运行的基础上调整业务逻辑，减少反复建设登录、会话、文件、审批和运营界面的工作。

### 原生对接 MA 协议，与底座持续演进

OpenAgentKit 原生对接百炼 Managed Agent（MA）协议，围绕会话、事件流、工具调用、人工审批、
多 Agent 协作与文件交付提供适配。开发者可以复用协议解析、事件归并和状态同步能力，
专注于业务场景与产品体验。组件、会话运行时和开发指南随 MA 能力演进持续更新。

### 可以从所需的一层开始

完整应用、UI 组件、会话运行时与 React hooks 可以按需选择。
已有后端的团队能够保留自己的接口与身份体系；已有前端的团队可以继续使用自己的界面，
复用会话状态与连接能力，逐步完成接入。

### 适配 Agent 任务的交互过程

工具调用、人工审批、子 Agent 执行和文件结果都有对应的展示与操作入口。
用户可以跟踪工作进展、作出必要决定，并在任务结束后获取结果；
历史与实时流的统一处理也支持继续未完成的工作。

### 源码、接口与开发指南一起交付

项目采用 Apache-2.0 许可证。组件支持源码复制和业务定制，会话能力通过公开 TypeScript 接口组合；
文档、示例与 Skill 为人工开发和 AI 辅助开发提供共同参考。
团队可以从完整示例起步，持续演进自己的 Agent 应用。

## 快速开始

开发与运行需要 Node.js ≥ 24.11.0 和 pnpm 9.15.9。

```bash
pnpm install
pnpm start:dev             # 首次引导配置，随后启动 server :8787 + web :5173 + console :5174
pnpm start                 # 读取 .env.production，构建并启动服务端 :8787
```

没有 `.env.development` 和旧 `.env` 时，`pnpm start:dev` 引导选择 Mock 或真实百炼，生成本机脚本的 `KIT_MACHINE_TOKENS`，
并以仅当前用户可读写的权限创建 `.env.development`。`.env.example` 只作模板，不会在启动时读取。
Mock 无需百炼凭据；真实百炼需输入 API Key（不回显），再选择 Workspace ID 或 Base URL。
管理端使用密码或企业登录。首次启动请按[账号初始化与升级手册](docs/auth-delivery.md)创建首管。
生产环境写在 `.env.production`，留空则使用平台或 shell 注入的值；生产入口拒绝占位值 `change-me`。
默认 Mock 数据位于 `.scratch/local-demo/data`，真实百炼数据位于仓库根 `.data`。

已有 `.env.development` 时直接复用，不重新选择模式、不替换令牌或补写字段。若只有旧 `.env`，
`pnpm start:dev` 会在启动前把它的原始内容复制到缺失的 `.env.development` 和
`.env.production`，不覆盖已有模式文件，也不删除 `.env`。`pnpm start` 不执行这次复制；没有
`.env.production` 时直接退出。复制后，开发和生产分别只加载各自的模式文件作为 dotenv 来源。
模式文件中的非空值覆盖 shell 同名变量。填入 Workspace ID 或 Base URL 后，另一地址字段的显式空值
也会覆盖 shell 继承值。启动日志只打印被覆盖的变量名和被创建的文件名。

用 `pnpm start:dev server web` 可只启动 Server 和体验页；Vue 体验页和 Server 用 `pnpm start:dev server web-vue` 启动。
文档站用 `pnpm start:dev storybook` 单独启动。服务端和体验页已经在跑时，用 `pnpm dev:desktop` 只开桌面窗口。
`pnpm start` 不接受这些目标，只启动已构建的服务端。
`pnpm setup` 可选，仅用于启用仓库 Git hooks。

### 项目配置 `kit.config.ts`

仓库根目录默认提供 `kit.config.ts`。`pnpm start:dev` 在文件缺失时创建默认配置，已有文件直接复用。
用 `defaults` 放公共值，用 `development` 和 `production` 放按环境覆盖的字段。
启动命令按 `KIT_ENV` 选环境段。优先级从低到高为内置默认值、`defaults`、当前环境段、有效环境变量。
已有 `.env.development`、`.env.production` 与平台环境继续可用。要使用文件里的值，需移除环境中的同名覆盖。
生产入口缺少项目文件时仍可用有效环境变量和内置默认值启动。

以下是选择本地 Mock 联调的配置。生产继承 `defaults`，仍采用默认网关选择并启用企业登录。

```ts
import type { KitConfig } from "./scripts/kit-config.ts";

export default {
  defaults: {
    provider: { gateway: "auto" },
    auth: { sso: { enabled: true } },
  },
  development: {
    provider: { gateway: "mock" },
    auth: { sso: { enabled: false } },
    storage: { dataDir: ".scratch/local-demo/data" },
  },
} satisfies KitConfig;
```

| 配置字段 | 对应环境变量 |
| --- | --- |
| `provider.gateway` | `KIT_GATEWAY` |
| `auth.sso.enabled` | `KIT_SSO_ENABLED` |
| `server.port`、`server.corsOrigins` | `PORT`、`KIT_CORS_ORIGINS` |
| `web.devPort` | `KIT_WEB_DEV_PORT` |
| `storage.dataDir`、`storage.driver` | `KIT_DATA_DIR`、`KIT_DB_DRIVER` |
| `eval.workspaces` | `KIT_EVAL_WORKSPACES` |

旧配置字段 `auth.keycloak.enabled` 仍可读取。同一配置段同时填写时，优先使用 `auth.sso.enabled`。

首次执行 `pnpm start:dev` 时，明确配置 `mock` 或 `sdk` 可跳过模式选择；`sdk` 仍引导填写百炼凭据。
生成的 `.env.development` 包含本地机器密钥和引导中填写的值，项目配置已提供的字段继续由项目文件读取。
已有模式文件原样复用。凭据及部署连接参数从模式文件或平台环境注入。

macOS 或 Linux 上，安装依赖后运行 `pnpm start:dev server`。
如需允许员工自行注册本地账号，在服务端设置 `KIT_MEMBER_REGISTRATION_ENABLED=true` 并保持员工密码登录开启，重启后刷新员工页。点击登录卡片底部的「注册」，填写用户名、密码和确认密码。注册后回到登录卡片，输入密码即可登录。自助注册默认关闭，开启后无需企业身份即可创建普通员工账号。仅允许企业成员接入的部署请保持关闭。

开发入口会自动准备本地 Keycloak，创建 `kit` Realm 与 `kit-web` 客户端。体验页同时提供成员账号密码和企业登录。
首次启动需要访问 GitHub 下载发行包，重启会复用本地数据。详见[开发时联动启动](./apps/server/README.md#开发时联动启动)。

### 配置

`pnpm start:dev` 自动生成 `.env.development`；也可以复制 `.env.example` 为 `.env.development` 后手动填写。
`pnpm start` 使用 `.env.production`，不会由引导自动生成。请复制 `.env.example` 为 `.env.production` 后填写。
打桌面安装包时，窗口连接的服务器地址是仓库根 `.env.production` 里的 `KIT_DESKTOP_SERVER_URL`。
GitHub 上没有这份文件，发布读取仓库变量 `KIT_DESKTOP_SERVER_URL`。
生产必须指定员工 HTTPS 页面，留空则构建失败。根目录 `pnpm build` 不编译桌面壳，编译壳使用 `pnpm build:desktop`。见[部署和打包](./docs/desktop-deployment.md)。
每个变量的含义见 [配置文件说明](./docs/configuration.md)。

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `BAILIAN_API_KEY` | 连接真实 Provider 时必填 | 百炼 API Key，只存在于服务端 |
| `BAILIAN_WORKSPACE_ID` | 与 `BAILIAN_BASE_URL` 二选一 | 用于推导 Provider 地址 |
| `BAILIAN_BASE_URL` | 与 `BAILIAN_WORKSPACE_ID` 二选一 | 显式指定 Provider 地址 |
| `KIT_MACHINE_TOKENS` | 可选 | 本地服务脚本按机器 ID 配置独立随机密钥。管理员交互使用 Cookie |
| `KIT_GATEWAY` | 否 | `auto`（默认）、`mock` 或 `sdk` |
| `KIT_SSO_ENABLED` | 否 | 企业登录默认开启。设为 `false` 时，两端仅保留各自开启的密码入口 |
| `KIT_OIDC_ISSUER` | 启用企业登录的独立服务或接入已有 Keycloak 时必填 | Realm 的完整 issuer 地址，须与令牌的 `iss` 一致 |
| `KIT_OIDC_CLIENT_ID` / `KIT_OIDC_AUDIENCE` | 启用企业登录的独立服务或接入已有 Keycloak 时必填 | OIDC 客户端 ID 和 Kit API 的 audience，两者须不同 |
| `KIT_DATA_DIR` | 否 | 本地数据目录。仓库内未设置时使用仓库根 `.data`，相对路径也相对仓库根。升级前的库若仍在 `apps/server` 下，开发启动会提示旧路径，不自动搬动 |
| `KIT_CORS_ORIGINS` | 否 | 允许跨域的体验页来源 |
| `KIT_PUBLIC_BASE_URL` | 否 | 跨域部署时的公开服务地址 |

企业登录开关兼容旧变量 `KIT_KEYCLOAK_ENABLED`。模式文件优先于 shell 和平台环境，同一来源同时设置两项时取非空的 `KIT_SSO_ENABLED`。

### 部署

- 前端：`pnpm build` 后静态托管 `apps/web/dist`、`apps/console/dist`、`apps/storybook/out`。
- 服务端：仓库内执行 `node apps/server/dist/bin.js` 时读取 `.env.production`，不跟随 shell 的 `KIT_ENV`，也不把文件配置写回进程环境。非空的旧静态管理员令牌将阻止 C 版启动。放在仓库其他目录的发行包只使用平台注入的环境。
- 数据目录：`KIT_DATA_DIR` 必须位于持久化磁盘。仓库内相对路径相对仓库根，未设置时为仓库根 `.data`。
- 反向代理：`/api` 与静态资源分别回退，不要把 API 错误改写成 HTML。
- 跨域直连：配置 `KIT_PUBLIC_BASE_URL` 与 `KIT_CORS_ORIGINS`；同源部署使用 `/api/config` 的空 `apiBaseUrl`。

完整说明见[部署文档](./apps/storybook/content/docs/guides.mdx)。

## 本地体验：创建 → 发布 → 预览调试 → 上架 → 对话

从管理端创建或导入配置，无需本地目录型示例工程：

```bash
pnpm start:dev
```

1. 打开[管理端](http://localhost:5174)，使用初始化的管理账号登录，进入「创建智能体」，
   选择「导入现有配置」或「从零开始创建」，填写展示信息、智能体配置及所需运行时资源。
2. 点击「下一步：预览调试」。若有待发布资源，先审阅本批次计划并显式确认发布；仅复用已有远端
   配置时直接进入预览。调试后点击「保存智能体」，保存为模版。
3. 在「智能体管理」列表点击「上架」，审阅计划并确认。使用本地密码登录时，在「成员管理」创建账号。
   企业员工可用 Keycloak 登录[体验页](http://localhost:5173)。允许自助入驻时，首次登录可选择「直接进入」创建无密码独立账号，
   或「关联已有账号」并验证原账号密码。独立账号不能合并，可在「账号与安全」设置账号密码。关闭员工密码登录时自动创建无密码成员。已有绑定直接进入。登录后在广场选择智能体开始对话。

`KIT_GATEWAY=mock` 使用本地模拟数据；连接真实 Provider 时，确认发布会创建远端资源。
测试与验收命令见 [`docs/validation.md`](./docs/validation.md)。

## 安全

- Provider 凭据（`BAILIAN_API_KEY`、vault credential 等）只存在于服务端，不下发浏览器、不写入仓库或日志。
- `apply` / `destroy` / `publish` / 上下架等破坏性操作必须经过 plan 与显式确认，不能代替用户补确认。
- 发现安全问题请不要公开提交 issue；请通过 GitHub Security Advisory 或维护者私下联系。

## 参与开发

先读 [`AGENTS.md`](./AGENTS.md)：它定义了冲突时的权威顺序、必须停下来记录阻塞的红线、
以及验收门禁。架构 / 目录 / 接口 / 协议 / 测试规则在 [`docs/`](./docs)。
```bash
pnpm gate        # typecheck + lint + test + build + 架构检查 + 文档检查
pnpm verify:push # pre-push hook 跑的就是这套
```

Issue 与反馈：https://github.com/modelstudioai/OpenAgentKit/issues

## License

Apache-2.0，见 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。

## FAQ

### 为什么改了 `.env` 或 `kit.config.ts`，重启后没生效？

`pnpm start:dev` 读取 `.env.development`，`pnpm start` 读取 `.env.production`。
旧 `.env` 只在开发启动时用于补建缺失的模式文件，`.env.example` 用来复制配置模板。
排查同名配置时，依次检查当前模式文件里的非空值、shell 或平台注入的值、`kit.config.ts`，前者优先。

### 没有百炼 API Key，可以先跑起来吗？

首次运行 `pnpm start:dev` 时选 Mock。已有 `.env.development` 时，设置 `KIT_GATEWAY=mock` 后重启。
Mock 提供本地模拟的资源和对话，成员登录仍由 Kit Server 校验。

### 怎么关闭企业登录？为什么启动时还在下载 Keycloak 或 Temurin？

在 `.env.development` 设置 `KIT_SSO_ENABLED=false`，再重新运行 `pnpm start:dev`。
关闭后开发入口会跳过 Keycloak 和 Java 的准备，员工使用 Kit 账密登录。
仍然看到下载日志时，核对启动时读取的 `.env.development` 及其中的开关值。

### 管理端和体验页分别用什么账号？

本地管理端使用独立的管理员账号登录。进入「成员管理」创建成员后，用该成员的账号密码登录体验页。
已绑定 Keycloak 的成员也可以在启用企业登录时用原企业账号登录。

### 为什么 `pnpm start:dev` 会先构建？

启动脚本会先准备所选应用依赖的 SDK 和组件包构建产物，再启动 Server 源码监听和前端 Vite。
直接运行启动命令即可，依赖构建由启动脚本处理。

### `pnpm start` 提示缺少 `.env.production` 怎么办？

从 `.env.example` 复制一份 `.env.production` 并填写生产配置。由平台注入的值可以在文件里留空。
`pnpm start` 会构建并启动 Server。用独立发布包部署时，通过部署平台向 Server 注入环境变量。 [独立发布产物](./docs/architecture.md#独立发布产物)

### 切换登录方式后，怎么继续查看历史会话和用量？

继续使用原数据库、数据目录和 Provider 配置。已绑定 Kit 账号的成员切到密码登录后，仍以原成员身份访问历史会话和用量。
仅支持 SSO 的成员要继续登录，需要开启企业登录并沿用原 Keycloak Realm。
