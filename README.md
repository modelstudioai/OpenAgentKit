# OpenAgentKit

**OpenAgentKit 是百炼提供的全栈解决方案套件，帮助企业搭建自有 Agent 应用。**

[![Deploy docs](https://github.com/modelstudioai/OpenAgentKit/actions/workflows/docs.yml/badge.svg)](https://github.com/modelstudioai/OpenAgentKit/actions/workflows/docs.yml)
[在线文档](https://modelstudioai.github.io/OpenAgentKit/) ·
[快速开始](https://modelstudioai.github.io/OpenAgentKit/docs/quickstart/) ·
[组件预览](https://modelstudioai.github.io/OpenAgentKit/docs/components/)

## 架构设计

![基于百炼 Managed Agent 的 OpenAgentKit 企业应用架构](./docs/images/managed-agent-architecture.png)

## 界面预览

![OpenAgentKit 对话页示例，数据分析助手对比各渠道新增用户并生成周报](./docs/images/web-chat.jpg)

## 如何接入

### 提供两条接入路径

| 使用方式 | 交付内容 | 如何开始 |
| --- | --- | --- |
| 搭建完整应用 | Agent 终端、管理端、Kit Server 与示例 | 配置服务，导入或创建 Agent，调试并上架，向成员开放使用 |
| 集成到已有系统 | UI 组件、会话运行时、React hooks 与开发 Skill | 复用完整对话界面，或按需组合组件，通过适配层连接现有百炼后端 |

这两条路径复用同一套会话契约与展示能力。团队可以先运行完整应用验证流程，
再根据业务需要定制界面或替换后端接入。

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

## 仓库组成

| 层 | 包 | 职责 |
| --- | --- | --- |
| 契约 | `@openagentkit/sdk/protocol` | SDK 子入口：同构事件、SSE 帧、错误模型与 API schema |
| SDK | `@openagentkit/sdk` 的功能入口 | 按功能提供请求、Provider、聊天、会话、文件、认证和用量；React 通过各功能 `/hooks` 可选接入，Kit Context 在 `/providers/kit/react`，通用屏幕判断在 `/hooks`；管理业务归 Console |
| UI 组件 | `@openagentpack/kit-chat-ui` | copy-in Chat 产品 UI（Radix + Tailwind v4） |
| 服务端 | `@openagentpack/kit-server` | NestJS 应用工厂，提供数据面 `/api/kit/*` 和控制面 `/api/admin/*` |

组件复制与组件目录命令位于 `scripts/kit/`，在仓库根目录通过
`pnpm kit:add <component> --dir <project>`、`pnpm catalog:list` 调用。

应用：`apps/web`（体验页）、`apps/web-vue`（体验页的 Vue 平行实现，不进发布产物）、`apps/console`（管理端）、`apps/server`（服务端）、`apps/desktop`（Electron 用户端，套体验页静态产物）。

## 目录结构

```text
OpenAgentKit/
├── apps/                       # 可运行应用
│   ├── web/                    # Web / H5 体验页
│   ├── web-vue/                # 体验页的 Vue 平行实现，不进发布产物
│   ├── console/                # 管理端
│   ├── server/                 # Kit Server
│   ├── desktop/                # Electron 用户端，套体验页静态产物
│   └── storybook/              # Fumadocs 文档站
├── packages/                   # 功能包
│   ├── sdk/                    # 会话运行时、协议、后端适配与 React hooks
│   ├── chat-ui/                # 对话与交互组件
│   ├── chat-ui-vue/            # chat-ui 的 Vue 3 平行实现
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

上游 SDK 使用 npm 正式发布的 `@openagentpack/sdk@0.11.0`，由精确版本与
`pnpm-lock.yaml` integrity 锁定。

## 快速开始

准备好 Node.js ≥ 24.11.0 和 pnpm 9.15.9，在仓库根目录运行以下命令。

```bash
pnpm install
pnpm start:dev
```

首次启动时，直接回车选择 **Mock**，无需百炼凭据。要接入**真实百炼**，选择 `2`，按提示输入 API Key，再填写 Workspace ID 或 Base URL。

启动脚本会复用仓库根目录的 `.env.development`。从 Mock 切换到百炼时，修改文件中的以下配置，然后重新运行 `pnpm start:dev`。

```dotenv
KIT_GATEWAY=sdk
BAILIAN_API_KEY=<你的百炼 API Key>
BAILIAN_WORKSPACE_ID=<你的百炼工作空间 ID>
BAILIAN_BASE_URL=
```

如果使用 Base URL，请填写 `BAILIAN_BASE_URL` 并将 `BAILIAN_WORKSPACE_ID` 留空。请勿提交包含密钥的配置文件。

使用本地密码登录时，先[创建管理员账号](./docs/auth-delivery.md#首管与账号维护)。
在[管理端](http://localhost:5174)创建并上架智能体后，用成员账号登录[体验页](http://localhost:5173)开始对话。

[环境配置](./docs/configuration.md) · [服务部署](./docs/architecture.md#独立发布产物) · [桌面端打包](./docs/desktop-deployment.md)

## 接入企业单点登录（SSO）

OpenAgentKit 通过 Keycloak 接入企业账号。macOS 和 Linux 下，按默认配置运行 `pnpm start:dev` 会[自动准备本地 Keycloak](./apps/server/README.md#开发时联动启动)。

1. **[接入已有 Keycloak](./apps/server/README.md#接入已有-keycloak)** 时，在 OIDC 客户端登记体验页回调地址和 Web Origins，配置 API 受众。
   在服务端设置 `KIT_OIDC_ISSUER`、`KIT_OIDC_CLIENT_ID` 和 `KIT_OIDC_AUDIENCE`，然后重启 Kit Server。
2. **员工登录**时，在[体验页](http://localhost:5173)选择「企业登录」，通过 Keycloak 验证后返回。已绑定的员工直接进入。
   允许自助入驻且开启员工密码登录时，[首次登录](./assets/skills/kit-keycloak/SKILL.md#绑定成员与验收)可选「关联已有账号」，验证原密码后沿用历史会话和额度。选择「直接进入」会创建无法合并的独立账号。
3. **[启用管理端企业登录](./assets/skills/kit-keycloak/SKILL.md#为-console-启用企业登录)** 需另行登记回调地址并设置 `KIT_OIDC_ADMIN_REDIRECT_URI`。
   建议用 `KIT_OIDC_ADMIN_GROUP` 限定管理员组。**若该项留空，所有通过企业认证的用户都能在首次登录管理端时获得管理员账号。**

## 本地体验：创建 → 发布 → 预览调试 → 上架 → 对话

1. 登录[管理端](http://localhost:5174)，进入「创建智能体」，
   选择「导入现有配置」或「从零开始创建」，填写展示信息、智能体配置及所需运行时资源。
2. 点击「下一步：预览调试」。若有待发布资源，先审阅本批次计划并显式确认发布；仅复用已有远端
   配置时直接进入预览。调试后点击「保存智能体」，保存为模版。
3. 在「智能体管理」列表点击「上架」，审阅计划并确认。使用本地密码登录时，在「成员管理」创建账号。
4. 用成员账号或企业账号登录[体验页](http://localhost:5173)，在广场选择已获授权的智能体开始对话。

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

[查看常见问题与解答](./FAQ.md)
