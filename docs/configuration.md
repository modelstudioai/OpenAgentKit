# 配置文件

模板是 [`.env.example`](../.env.example)，启动和打包都不读它。真实文件不提交。
开发环境文件是 `.env.development`。`pnpm start:dev` 在没有现有配置时引导生成该文件，桌面开发窗口也读取它。
生产命令只读 `.env.production`：`pnpm start`、服务端生产入口、桌面安装包构建。这份文件需要从模板复制，不会自动生成。
文件里的非空值覆盖 shell 同名变量。桌面壳不读 `KIT_PUBLIC_BASE_URL`。
员工端默认同时提供 Kit 成员密码和 Keycloak 企业登录。启用企业登录的独立服务须同时配置
`KIT_OIDC_ISSUER`、`KIT_OIDC_CLIENT_ID` 和 `KIT_OIDC_AUDIENCE`，macOS / Linux 开发入口可准备本地 Keycloak。
设置 `KIT_SSO_ENABLED=false` 后，Kit 只接受成员密码登录，可省略 Keycloak 配置。
旧变量 `KIT_KEYCLOAK_ENABLED` 继续有效。同一环境文件或同一组注入变量中，非空的 `KIT_SSO_ENABLED` 优先。

| key | 默认项 | 是否必填 | 描述 |
| --- | --- | --- | --- |
| `BAILIAN_API_KEY` | 空 | 连接真实百炼时必填 | 百炼 API Key，只在服务端 |
| `BAILIAN_BASE_URL` | 空 | 与 `BAILIAN_WORKSPACE_ID` 二选一 | Provider 地址 |
| `BAILIAN_WORKSPACE_ID` | 空 | 与 `BAILIAN_BASE_URL` 二选一 | 用于推导 Provider 地址 |
| `PORT` | `8787` | 否 | Kit Server 端口 |
| `KIT_DATA_DIR` | `.data` | 否 | 本地数据目录。相对路径相对仓库根 |
| `KIT_DB_DRIVER` | `sqlite` | 否 | `sqlite`、`mysql` 或 `postgres`（别名 `pg`） |
| `KIT_DATABASE_URL` | 空 | 使用 MySQL 或 PostgreSQL 时必填 | 数据库连接地址 |
| `KIT_MEMBER_PASSWORD_LOGIN_ENABLED` | `true` | 否 | 员工密码入口，关闭后也拒绝直接登录请求 |
| `KIT_ADMIN_PASSWORD_LOGIN_ENABLED` | `true` | 否 | 管理密码入口，关闭前核实其他管理路径 |
| `KIT_OIDC_ADMIN_REDIRECT_URI` | 空 | 管理端企业登录必填 | 精确的管理端回调，独立于员工入口 |
| `KIT_OIDC_USER_GROUP` | 空 | 否 | 员工企业登录的完整组路径，留空不校验该组 |
| `KIT_OIDC_ADMIN_GROUP` | 空 | 否 | 管理企业登录开启且未设组时，所有经企业认证的用户可自动成为管理员 |
| `KIT_MACHINE_TOKENS` | 空 | 否 | 机器调用身份及独立密钥，轮换与升级见[交付手册](auth-delivery.md) |
| `KIT_WEB_DEV_PORT` | `5173` | 否 | 本地体验页端口。桌面开发窗口打开这个地址 |
| `KIT_SSO_ENABLED` | `true` | 否 | `false` 时停用企业登录，开发入口跳过本地 Keycloak |
| `KIT_OIDC_ISSUER` | 空 | 启用企业登录的独立服务与后两项一起必填 | Realm issuer，例如 `https://sso.example.com/realms/kit`。本地回环地址可以是 HTTP |
| `KIT_OIDC_CLIENT_ID` | 空 | 启用企业登录的独立服务与前后两项一起必填 | OIDC 客户端 ID |
| `KIT_OIDC_AUDIENCE` | 空 | 启用企业登录的独立服务与前两项一起必填 | access token audience，须与客户端 ID 不同 |
| `KIT_KEYCLOAK_USERS_URL` | 按 issuer 生成 | 否 | Console 打开的用户管理页。含 `#` 时加引号 |
| `KIT_KEYCLOAK_HOME` | 按需下载 | 否 | 已解压的 Keycloak 目录。相对路径相对仓库根 |
| `KIT_KEYCLOAK_JAVA_HOME` | 优先本机 Java | 否 | 指定 Java。没有兼容 Java 时下载 Temurin 21 |
| `KIT_KEYCLOAK_ADMIN_FILE` | `.scratch/keycloak-bootstrap-admin.json` | 否 | 已有实例的管理员 JSON，字段为 `username` 和 `password` |
| `KIT_JWT_SECRET` | 空 | 否 | 可选的 JWT 身份扩展 |
| `KIT_CORS_ORIGINS` | `http://localhost:5173,http://localhost:5174,http://localhost:5175,http://127.0.0.1:5173,http://127.0.0.1:*` | 否 | 跨域来源，逗号分隔 |
| `KIT_PUBLIC_BASE_URL` | 空 | 否 | 服务端公开地址。留空表示与页面同源。桌面壳不读 |
| `KIT_WEB_ROOT` | 空 | 否 | 可选员工静态站点目录。发行包使用 `sites/web` 的绝对路径，默认仅 API。见[部署说明](./desktop-deployment.md) |
| `KIT_DESKTOP_SERVER_URL` | 空 | 生产桌面必填 | 客户员工站点 HTTPS 入口，禁止账号、密码、查询参数和片段。生产文件不存在时才读取环境变量。开发时留空使用 Vite 同源代理，可另设开发 API 地址 |
| `ADMIN_TOKEN`、`KIT_ADMIN_TOKENS` | 空 | 兼容期可选 | 旧脚本使用，新部署应使用独立机器身份 |
| `KIT_GATEWAY` | `auto` | 否 | `auto`、`mock` 或 `sdk`。`auto` 在有凭据时走 SDK，否则走 mock |
| `KIT_EVAL_WORKSPACES` | 空 | 否 | 评测页可浏览的 workspace 根目录，逗号分隔 |
