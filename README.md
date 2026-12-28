# OpenAgentKit

**OpenAgentKit 是百炼提供的全栈解决方案套件，帮助企业搭建自有 Agent 应用。**

[![Deploy docs](https://github.com/modelstudioai/OpenAgentKit/actions/workflows/docs.yml/badge.svg)](https://github.com/modelstudioai/OpenAgentKit/actions/workflows/docs.yml)
[在线文档](https://modelstudioai.github.io/OpenAgentKit/) ·
[快速开始](https://modelstudioai.github.io/OpenAgentKit/docs/quickstart/) ·
[组件预览](https://modelstudioai.github.io/OpenAgentKit/docs/components/)

<table>
<tr>
<td width="50%" align="center" valign="top">

### 介绍视频

https://github.com/user-attachments/assets/e386912f-dcf8-4394-a234-e6008474236c

</td>
<td width="50%" align="center" valign="top">

### 界面预览

![OpenAgentKit 对话页示例，数据分析助手对比各渠道新增用户并生成周报](./docs/images/web-chat.jpg)

</td>
</tr>
<tr>
<td align="center"><a href="./apps/storybook/public/videos/openagentkit-intro.mp4?raw=1">下载 MP4（1:03 · 8.5 MB）</a></td>
<td align="center"><a href="./docs/images/web-chat.jpg">查看原图</a></td>
</tr>
</table>

## 优势

### 快速上线企业级 Agent 应用

OpenAgentKit 原生对接百炼 Managed Agent API 和会话事件流协议，内置流式对话、工具调用与审批、文件渲染与预览。
团队可直接复用企业单点登录（SSO）、权限控制、用量监控和限额管理，缩短从接通 API 到生产上线的周期。

### 全栈开源，按需集成与定制

开发者可以按需组合 React 或 Vue 3 对话组件与会话 SDK，快速搭建应用或将对话能力嵌入现有系统。
整套应用以 Apache-2.0 许可证开源，团队也可以直接修改员工端、管理端和 Kit Server 的源码，定制界面和业务流程。

### 集中管理 Agent，统一分发与更新

管理员只需维护一套 Agent 配置，按成员或用户组授权，就能让指定团队或全体员工共用同一个 Agent。
模型、提示词、工具或技能统一更新后，新会话采用新配置，已有会话沿用原配置，员工无需手动升级。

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

## 如何接入

### 提供两条接入路径

| 使用方式 | 交付内容 | 如何开始 |
| --- | --- | --- |
| 搭建完整应用 | Agent 终端、管理端、Kit Server 与示例 | 配置服务，导入或创建 Agent，调试并上架，向成员开放使用 |
| 集成到已有系统 | UI 组件、会话运行时、React hooks 与开发 Skill | 复用完整对话界面，或按需组合组件，通过适配层连接现有百炼后端 |

这两条路径复用同一套会话契约与展示能力。团队可以先运行完整应用验证流程，
再根据业务需要定制界面或替换后端接入。

### 按需复用组件与会话能力

| 能力 | 用途 | 入口 |
| --- | --- | --- |
| UI 组件 | 组合消息、输入框、附件和工具审批卡片 | [React](./packages/chat-ui) · [Vue 3](./packages/chat-ui-vue) |
| 会话运行时 | 不依赖 UI 框架，管理消息状态、流式回复和断线重连 | [`@openagentkit/sdk/chat`](./packages/sdk/src/chat/index.ts) |
| 框架适配 | 用 `useChat` 发送消息、停止生成、审批工具调用 | [React Hooks](./packages/sdk/src/chat/hooks/index.ts) · [Vue Composables](./packages/sdk/src/chat/hooks-vue/index.ts) |
| 本地工具 | 按会话授权 Agent 使用本机文件、终端、MCP 和 Skill | [桌面端内置，浏览器需连接同机 CLI](./docs/local-tools.md) |
| 后端接入 | 连接 Kit Server 或已接入百炼的自建后端 | [ChatProvider 接入指南](./apps/storybook/content/docs/sdk/custom-backend.mdx) |
| 开发 Skill | 让编码助手集成组件和会话、适配后端、配置数据库和企业登录 | [使用指南](./apps/storybook/content/docs/skill/index.mdx) · [Skill 目录](./assets/skills) |

## 仓库组成

| 模块 | 职责 | 源码 |
| --- | --- | --- |
| 用户端 | 在 Web、H5 和桌面端浏览智能体、发起对话 | [React](./apps/web) · [Vue 3 参考实现](./apps/web-vue) · [Electron](./apps/desktop) |
| 管理端 | 配置和上架智能体，管理成员、权限与用量 | [Console](./apps/console) |
| 服务端 | 处理身份认证、会话管理和百炼调用 | [Kit Server](./apps/server) |
| SDK | 封装会话协议、流式消息和后端适配 | [`@openagentkit/sdk`](./packages/sdk) |
| 对话组件 | 提供消息、输入框、附件和工具审批组件 | [React](./packages/chat-ui) · [Vue 3](./packages/chat-ui-vue) |
| 开发与评测 | 预览组件、使用开发 Skill、对比评测结果 | [文档站](./apps/storybook) · [开发 Skill](./assets/skills) · [评测工具](./packages/eval) |

## 架构预览

![基于百炼 Managed Agent 的 OpenAgentKit 企业应用架构](./docs/images/managed-agent-architecture.png)

## 目录结构

```text
OpenAgentKit/
├── apps/                       # 可运行应用
│   ├── web/                    # React 体验页（Web / H5）
│   ├── web-vue/                # Vue 3 体验页（参考实现，暂不随版本发布）
│   ├── console/                # 智能体与成员管理端
│   ├── server/                 # Kit Server（NestJS）
│   ├── desktop/                # Electron 桌面端，加载员工站点并运行本地工具
│   └── storybook/              # 文档站与组件预览
│       └── content/docs/       # 使用指南、SDK 与 API 文档
├── packages/                   # 功能包
│   ├── sdk/                    # 会话协议与运行时、后端适配、React / Vue 接口
│   ├── chat-ui/                # React 对话组件
│   ├── chat-ui-vue/            # Vue 3 对话组件
│   ├── local-tools/            # 本地工具运行时与独立 CLI
│   └── eval/                   # Skill 评测与结果对比
├── assets/skills/              # 生成的开发 Skill
├── scripts/                    # 开发与构建脚本
│   ├── kit/                    # 组件复制、图标生成与账号维护
│   ├── skills/                 # 生成与打包开发 Skill
│   │   └── src/                # 开发 Skill 源码
│   ├── start.mjs               # 开发与生产启动入口
│   ├── dev.mjs                 # 启动本地开发服务
│   ├── load-env.mjs            # 加载项目配置与环境变量
│   ├── build-release.mjs       # 打包服务端、体验页、管理端和文档站
│   └── desktop-release.mjs     # 桌面端版本与发布管理
├── docs/                       # 架构、接口、协议与验收文档
│   ├── adr/                    # 架构决策记录
│   ├── images/                 # 架构图与界面截图
│   ├── research/               # 技术调研
│   └── skills/                 # 贡献者工具（React 转 Vue）
├── .github/workflows/          # GitHub Actions 构建与发布流程
├── .githooks/                  # Git 提交与推送检查
├── .env.example                # 环境变量模板
├── kit.config.ts               # 项目默认配置与环境覆盖
├── FAQ.md                      # 常见问题与解答
├── AGENTS.md                   # 仓库开发规则入口
├── package.json                # 根依赖与常用命令
└── pnpm-workspace.yaml         # 工作区配置
```

上游 SDK 使用 npm 发布的 beta 版 `@openagentpack/sdk@0.12.0-beta-1f9898c-05920099-20261222`，由精确版本与
`pnpm-lock.yaml` integrity 锁定。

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

通过 Kit 新建并发布 Agent 时，Kit 保留原有工具和指令，注册七项[本地工具](./docs/local-tools.md)直调入口、扩展清单、扩展调用和澄清入口。
已有 Agent、版本和会话不会自动升级。成员在当前会话中连接电脑，选定工作目录并启用本地工具后，文件和终端工具一起可用。MCP 与 Skill 需另行勾选。
百炼负责推理和云端工具调用，用户电脑执行已授权的本地工具，并将结果返回当前会话。

`KIT_GATEWAY=mock` 使用本地模拟数据；连接真实 Provider 时，确认发布会创建远端资源。
测试与验收命令见 [`docs/validation.md`](./docs/validation.md)。

## 开发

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
