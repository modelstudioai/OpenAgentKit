# FAQ

## 为什么改了 `.env` 或 `kit.config.ts`，重启后没生效？

`pnpm start:dev` 读取 `.env.development`，`pnpm start` 读取 `.env.production`。
旧 `.env` 只在开发启动时用于补建缺失的模式文件，`.env.example` 用来复制配置模板。
排查同名配置时，依次检查当前模式文件里的非空值、shell 或平台注入的值、`kit.config.ts`，前者优先。

## 没有百炼 API Key，可以先跑起来吗？

首次运行 `pnpm start:dev` 时选 Mock。已有 `.env.development` 时，设置 `KIT_GATEWAY=mock` 后重启。
Mock 提供本地模拟的资源和对话，成员登录仍由 Kit Server 校验。

## 怎么关闭企业登录？为什么启动时还在下载 Keycloak 或 Temurin？

在 `.env.development` 设置 `KIT_SSO_ENABLED=false`，再重新运行 `pnpm start:dev`。
关闭后开发入口会跳过 Keycloak 和 Java 的准备，员工使用 Kit 账密登录。
仍然看到下载日志时，核对启动时读取的 `.env.development` 及其中的开关值。

## 管理端和体验页分别用什么账号？

本地管理端使用独立的管理员账号登录。进入「成员管理」创建成员后，用该成员的账号密码登录体验页。
已绑定 Keycloak 的成员也可以在启用企业登录时用原企业账号登录。

## 为什么 `pnpm start:dev` 会先构建？

启动脚本会先准备所选应用依赖的 SDK 和组件包构建产物，再启动 Server 源码监听和前端 Vite。
直接运行启动命令即可，依赖构建由启动脚本处理。

## `pnpm start` 提示缺少 `.env.production` 怎么办？

从 `.env.example` 复制一份 `.env.production` 并填写生产配置。由平台注入的值可以在文件里留空。
`pnpm start` 会构建并启动 Server。用独立发布包部署时，通过部署平台向 Server 注入环境变量。 [独立发布产物](./docs/architecture.md#独立发布产物)

## 切换登录方式后，怎么继续查看历史会话和用量？

继续使用原数据库、数据目录和 Provider 配置。已绑定 Kit 账号的成员切到密码登录后，仍以原成员身份访问历史会话和用量。
仅支持 SSO 的成员要继续登录，需要开启企业登录并沿用原 Keycloak Realm。
