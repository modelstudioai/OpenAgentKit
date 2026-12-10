# 配置文件

模板是 [`.env.example`](../.env.example)，启动和打包都不读它。真实文件不提交。
开发命令只读 `.env.development`：`pnpm dev`、`pnpm start:dev`、桌面开发窗口。`pnpm start:dev` 在文件不存在时会生成。
生产命令只读 `.env.production`：`pnpm start`、服务端生产入口、桌面安装包构建。这份文件需要从模板复制，不会自动生成。
文件里的非空值覆盖 shell 同名变量。桌面壳不读 `KIT_PUBLIC_BASE_URL`。

| key | 默认项 | 是否必填 | 描述 |
| --- | --- | --- | --- |
| `BAILIAN_API_KEY` | 空 | 连接真实百炼时必填 | 百炼 API Key，只在服务端 |
| `BAILIAN_BASE_URL` | 空 | 与 `BAILIAN_WORKSPACE_ID` 二选一 | Provider 地址 |
| `BAILIAN_WORKSPACE_ID` | 空 | 与 `BAILIAN_BASE_URL` 二选一 | 用于推导 Provider 地址 |
| `PORT` | `8787` | 否 | Kit Server 端口 |
| `KIT_DATA_DIR` | `.data` | 否 | 本地数据目录。相对路径相对仓库根 |
| `KIT_DB_DRIVER` | `sqlite` | 否 | `sqlite`、`mysql` 或 `postgres`（别名 `pg`） |
| `KIT_DATABASE_URL` | 空 | 使用 MySQL 或 PostgreSQL 时必填 | 数据库连接地址 |
| `ADMIN_TOKEN` | 空 | 管理端登录需要有效值 | 开发引导写入随机令牌。生产可留空，改用平台注入。生产入口拒绝 `change-me` |
| `KIT_KEYCLOAK_ENABLED` | `true` | 否 | `false` 关闭 Keycloak 联动与 OIDC，`oidc` 回到 `member` |
| `KIT_AUTH_MODE` | 开发入口在 macOS / Linux 上为 `oidc`，独立服务为 `member` | 否 | `oidc`、`member` 或 `anonymous` |
| `KIT_OIDC_PASSWORD_LOGIN` | 关闭 | 否 | `true` 时 OIDC 模式同时允许本地用户名密码 |
| `KIT_WEB_DEV_PORT` | `5173` | 否 | 本地体验页端口。桌面开发窗口打开这个地址 |
| `KIT_OIDC_ISSUER` | 空 | 接入已有 Keycloak 时必填 | Realm issuer，例如 `https://sso.example.com/realms/kit` |
| `KIT_OIDC_CLIENT_ID` | 空 | 接入已有 Keycloak 时必填 | Web 的公开 OIDC 客户端 ID |
| `KIT_OIDC_AUDIENCE` | 空 | 接入已有 Keycloak 时必填 | access token audience，须与客户端 ID 不同 |
| `KIT_KEYCLOAK_USERS_URL` | 按 issuer 生成 | 否 | Console 打开的用户管理页。含 `#` 时加引号 |
| `KIT_KEYCLOAK_HOME` | 按需下载 | 否 | 已解压的 Keycloak 目录。相对路径相对仓库根 |
| `KIT_KEYCLOAK_JAVA_HOME` | 优先本机 Java | 否 | 指定 Java。没有兼容 Java 时下载 Temurin 21 |
| `KIT_KEYCLOAK_ADMIN_FILE` | `.scratch/keycloak-bootstrap-admin.json` | 否 | 已有实例的管理员 JSON，字段为 `username` 和 `password` |
| `KIT_JWT_SECRET` | 空 | 否 | 可选的 JWT 身份扩展 |
| `KIT_CORS_ORIGINS` | `http://localhost:5173,http://localhost:5174,http://localhost:5175,http://127.0.0.1:5173,http://127.0.0.1:*` | 否 | 跨域来源，逗号分隔 |
| `KIT_PUBLIC_BASE_URL` | 空 | 否 | 服务端公开地址。留空表示与页面同源。桌面壳不读 |
| `KIT_SESSION_MESSAGE_SYNC_MODE` | `stream` | 否 | `stream` 或 `webhook`。缺省 `stream`：本地实时流看见主会话结束就入队，由调度器写入 MongoDB。未知值拒绝启动 |
| `KIT_WEBHOOK_PUBLIC_URL` | 空 | `webhook` 模式必填 | 百炼终态回调的公网地址。只在 `KIT_SESSION_MESSAGE_SYNC_MODE=webhook` 时登记，管理端不能改写。`stream` 模式忽略这一项。签名密钥在首次登记时写入数据目录 |
| `KIT_MONGODB_URL` | `mongodb://127.0.0.1:27017/kit` | 否 | MongoDB 连接串，必须包含数据库名。缺省连本机。设为 `off` 则不写正文，打开历史返回错误。集合固定 `kit_session_messages`，启动后创建 `sessionId` + `ordinal` 和 `sessionId` + `eventId` 两个唯一索引 |
| `KIT_DESKTOP_SERVER_URL` | `http://127.0.0.1:8787` | 否 | 桌面窗口要连接的地址。不写时连本机 8787。显式填写时须为不带账号、密码、查询参数或片段的 http(s) 绝对地址。GitHub 上 stable 可改用同名环境变量，channel 用工作流输入 `desktop_server_url` |
| `KIT_ADMIN_TOKENS` | 空 | 否 | 追加 `<token>:<role>`，逗号分隔。`role` 为 `admin` 或 `auditor` |
| `KIT_GATEWAY` | `auto` | 否 | `auto`、`mock` 或 `sdk`。`auto` 在有凭据时走 SDK，否则走 mock |
| `KIT_EVAL_WORKSPACES` | 空 | 否 | 评测页可浏览的 workspace 根目录，逗号分隔 |
