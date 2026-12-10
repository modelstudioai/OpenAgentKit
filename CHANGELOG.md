# Changelog

## 未发布（首个公开版本）

OpenAgentKit 的首个公开版本，提供搭建百炼 Managed Agent 体验页与管理端的全栈套件。

### 包含

- **SDK**：`@openagentkit/sdk` 按聊天、会话、文件、智能体、用量与认证提供功能入口；
  会话运行时按 Stream → Request → Provider → Chat 分层，React 接入位于各功能 `hooks/`。
- **UI**：`@openagentpack/kit-chat-ui` 提供基于 Radix + Tailwind v4 的 copy-in 对话组件与
  冻结设计 token。
- **Server**：`@openagentpack/kit-server` 提供数据面 `/api/kit/*` 与控制面 `/api/admin/*`，
  支持 mock 与百炼 Managed Agent gateway。
- **应用**：`apps/web` 体验页、`apps/console` 管理端、`apps/storybook` 文档站、
  `apps/desktop` 只套用户端的 Electron 桌面壳。
- **工具**：`pnpm kit:add` 组件复制、OpenAPI 生成、Skill 生成与评测、桌面 Release。
- **质量**：typecheck、Biome lint、Vitest、Playwright E2E、dependency-cruiser、文档一致性
  与零内网依赖检查。

### 关闭 SSO 前升级客户端

只接受 `auth.mode=oidc` 的旧版 React Web / H5 和 Vue 体验页，以及内置这类 React 产物的 Windows 与 macOS
桌面包，在服务端关闭 SSO 并返回 `auth.mode=member` 后会在登录页初始化时报错。

升级期间保持 SSO 开启，先发布支持 `member` 的新版体验页，并让桌面用户安装新版桌面包。
确认仍在使用的客户端已升级后，再设置 `KIT_SSO_ENABLED=false` 并重启 Kit Server。
[关闭企业登录的升级步骤](./apps/server/README.md#关闭企业登录前升级客户端)

### 说明

- 包当前以 workspace 方式消费，尚未发布 npm。
- 桌面壳的服务器地址使用 `KIT_DESKTOP_SERVER_URL`：开发读 `.env.development`，本地打 Release 读 `.env.production` 并编译进安装包。GitHub 上读取仓库变量，未设置时安装包连接 `http://127.0.0.1:8787`。安装包为 Windows x64 exe、
  Mac Intel dmg 和 Mac M 系列 dmg。安装盘上的「隐私与安全性」是网址文件，下载后双击仍打开系统设置里的这一页。正式版版本来自 `apps/desktop/package.json`，channel 按
  channel 名、提交哈希和 UTC 分钟现算，不同 channel 各自一个 Release。
