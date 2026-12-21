# apps/web — 体验页

终端用户使用的纯静态 CSR 页面：成员登录后浏览智能体广场、创建会话、流式对话、处理工具
审批、查看文件产物与个人用量。

本文件面向人类读者；页面职责、断点与宿主能力约定见 [AGENTS.md](./AGENTS.md)。

## 主要功能

- **成员登录**：体验页同时提供成员账号密码和企业登录，企业账号由管理员绑定到对应成员。启动时校验后端的双登录配置，
  配置不完整时显示错误。登录、恢复与退出由 SDK 的 member-auth provider 管理。
- **广场与新建聊天**：按分类浏览已上架 Agent，查看用量与最近会话，进入聊天或新建会话。
- **对话**：SSE 流式消息、历史与实时归并、断线续传、停止执行、思考过程、工具审批、
  Artifact 预览与下载、附件上传与挂载、子 Agent 线程。
- **会话目录**：按 Agent 分组的会话侧栏，支持最近会话、重命名、归档、删除与分页加载。
- **用量**：每日/月度 Token、执行时长、月度限额与超限横幅；时间统一按北京时间展示。
- **完成通知**：首次发送时按需申请浏览器通知权限。当前会话以远端状态事件的时间戳累计运行时长，
  超过 5 分钟并正常完成后提醒。点击通知回到页面查看结果。
- **响应式**：同一包覆盖桌面与 H5，窄屏通过抽屉提供导航和会话入口。

## 品牌配置

侧栏顶部的产品名和 Logo 由管理端「系统 → 配置」的品牌配置页维护，支持上传图片或填写 URL。
Web 启动时读取 `GET /api/config` 的 `branding` 字段，不再读取 `.env` 或构建时注入。

- `productName`：产品名称，默认使用 `OpenAgentKit`。升级时，服务端仅更新未经管理员保存的旧默认名称。
- `logoUrl`：可选 Logo；上传图片时指向 `/api/branding/logo?v=<hash>`，也可填写员工端本地路径
  （如 `/brand/kit-logo.svg`）或在线 `http(s)` URL

没有配置 Logo 时显示产品名首字母；Logo 加载失败也会回退到首字母标记。

## 快速开始

```bash
pnpm install
pnpm start:dev web        # http://localhost:5173
```

完整本地环境：

```bash
pnpm start:dev            # server + web + console
```

首次使用需要在管理端（`http://localhost:5174`）创建成员，再用该账号登录体验页。
没有百炼凭据时设置 `KIT_GATEWAY=mock` 即可跑通对话链路。

只启动 web 时，server 需要已启动或通过 `?api=` 指定地址：

```text
http://localhost:5173/?api=http://localhost:8787
```

## 独立构建与代理调试

在仓库根目录运行 `pnpm dev:web` 可单独启动 Web 开发服务，运行 `pnpm build:web` 可构建 Web
及其工作区依赖。默认产物写入 `apps/web/dist`，文件名包含内容哈希。

需要将远端页面的静态资源映射到本机时，在根目录的 `.env.development` 中设置
`KIT_WEB_PROXY_DEBUG=1` 后运行 `pnpm dev:web`。开发服务会额外启动监听构建，使用固定文件名。
将页面的入口资源映射到 `http://localhost:5173/dist/assets/index.js` 和
`http://localhost:5173/dist/assets/index.css`，每次重建完成后刷新页面即可。
跨域加载时，用 `KIT_WEB_DEV_CORS_ORIGIN` 指定可信的页面来源，多个来源用逗号分隔。
只需一次性生成固定文件名时，可在命令行设置 `KIT_WEB_NO_HASH=1` 后执行 `pnpm build:web`。

## 页面路由

路由使用路径段，由 `src/lib/use-route.ts` 解析；静态托管需对应用路径回退 index.html（SPA fallback）：

| URL | 页面 |
| --- | --- |
| `/` | 新任务页（默认首页） |
| `/plaza` | 智能体广场 |
| `/usage` | 我的用量 |
| `/chat/<slug>` | 指定 Agent 的聊天页 |
| `/chat/<slug>/<session>` | 直达具体会话 |

旧查询参数深链（`/?agent=<slug>&session=<id>`、`/?view=plaza|usage|new`）仅在根路径兼容解析，
首次访问自动归一为路径形式；`?api=`、`?lang=` 等宿主参数在导航时原样保留。页面不假设与 server 同源。

## 代码结构

```text
src/features/auth/       成员登录表单、Kit 会话恢复与企业登录回调
src/features/plaza/      智能体广场
src/features/new-chat/   新建聊天选择
src/features/chat/       输入绑定与资源面板
src/features/layout/     体验页布局、会话侧栏与移动抽屉
src/features/usage/      用量、限额、热力图与额度申请
src/lib/kit.ts           SDK client / controller 启动装配
src/lib/backend.ts       公开 Client 的示例接口映射
src/lib/chat-backend.ts  公开 ChatProvider 的示例后端配置
src/lib/host.ts          宿主能力读取与浏览器降级
src/lib/use-route.ts     路径路由
e2e/                     Playwright 全栈与专项用例
```

Agent 资源查询及目录、附件、发送等调用流程复用 `@openagentkit/sdk/agents/hooks`、`@openagentkit/sdk/sessions/hooks`、`@openagentkit/sdk/files/hooks` 与 `@openagentkit/sdk/chat/hooks` 的公开 Hooks；
Web 负责后端配置、组件绑定、路由和纯 UI 状态。

## 验证

```bash
pnpm --filter web typecheck
pnpm --filter web test
pnpm --filter web build
pnpm e2e                  # 构建 server 后启动 mock 全栈，覆盖 web + console
```

`pnpm e2e` 默认使用系统 Chrome；CI 可设 `KIT_E2E_CHANNEL=chromium`。成员登录、用量、
多 Agent 与布局等专项用例各自有独立 Playwright 配置。

## 相关文档

- [体验页不变量](./AGENTS.md)
- [本地 Demo](../../apps/storybook/content/docs/local-demo.mdx)
- [核心概念](../../apps/storybook/content/docs/concepts.mdx)
- [验收矩阵](../../docs/validation.md)
