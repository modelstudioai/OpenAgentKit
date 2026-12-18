# 配置文件

模板是 [`.env.example`](../.env.example)，启动和打包都不读它。真实文件不提交。
开发命令只读 `.env.development`：`pnpm dev`、`pnpm start:dev`、桌面开发窗口。`pnpm start:dev` 在文件不存在时会生成。
生产命令只读 `.env.production`：`pnpm start`、服务端生产入口、桌面安装包构建。这份文件需要从模板复制，不会自动生成。
文件里的非空值覆盖 shell 同名变量。桌面壳不读 `KIT_PUBLIC_BASE_URL`。
员工端同时提供 Kit 成员密码登录和 Keycloak 企业登录。独立运行 Kit Server 时，`KIT_OIDC_ISSUER`、`KIT_OIDC_CLIENT_ID` 和 `KIT_OIDC_AUDIENCE` 必须一起配置。macOS / Linux 开发入口在这三项为空时准备本地 Keycloak。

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
| `KIT_WEB_DEV_PORT` | `5173` | 否 | 本地体验页端口。桌面开发窗口打开这个地址 |
| `KIT_OIDC_ISSUER` | 空 | 独立运行时与后两项一起必填 | Realm issuer，例如 `https://sso.example.com/realms/kit`。本地回环地址可以是 HTTP |
| `KIT_OIDC_CLIENT_ID` | 空 | 独立运行时与前后两项一起必填 | Web 的公开 OIDC 客户端 ID |
| `KIT_OIDC_AUDIENCE` | 空 | 独立运行时与前两项一起必填 | access token audience，须与客户端 ID 不同 |
| `KIT_KEYCLOAK_USERS_URL` | 按 issuer 生成 | 否 | Console 打开的用户管理页。含 `#` 时加引号 |
| `KIT_KEYCLOAK_HOME` | 按需下载 | 否 | 已解压的 Keycloak 目录。相对路径相对仓库根 |
| `KIT_KEYCLOAK_JAVA_HOME` | 优先本机 Java | 否 | 指定 Java。没有兼容 Java 时下载 Temurin 21 |
| `KIT_KEYCLOAK_ADMIN_FILE` | `.scratch/keycloak-bootstrap-admin.json` | 否 | 已有实例的管理员 JSON，字段为 `username` 和 `password` |
| `KIT_JWT_SECRET` | 空 | 否 | 可选的 JWT 身份扩展 |
| `KIT_CORS_ORIGINS` | `http://localhost:5173,http://localhost:5174,http://localhost:5175,http://127.0.0.1:5173,http://127.0.0.1:*` | 否 | 跨域来源，逗号分隔 |
| `KIT_PUBLIC_BASE_URL` | 空 | 否 | 服务端公开地址。留空表示与页面同源。桌面壳不读 |
| `KIT_SESSION_MESSAGE_SYNC_MODE` | `stream` | 否 | `stream` 或 `webhook`。缺省 `stream`：本地实时流看见主会话结束就入队，由调度器写入 MongoDB。未知值拒绝启动 |
| `KIT_WEBHOOK_PUBLIC_URL` | 空 | `webhook` 模式必填 | 百炼终态回调的公网地址。只在 `KIT_SESSION_MESSAGE_SYNC_MODE=webhook` 时登记，管理端不能改写。`stream` 模式忽略这一项。签名密钥在首次登记时写入数据目录 |
| `KIT_MONGODB_URL` | `mongodb://127.0.0.1:27017/kit` | 否 | 唯一的 MongoDB 连接配置，必须包含数据库名。可明确识别的未编码凭据由连接层处理，完整连接串加引号；限制见下文。缺省连本机。设为 `off` 则不回写正文，员工历史直接读云端。集合固定 `kit_session_messages`，启动后创建 `sessionId` + `ordinal` 和 `sessionId` + `eventId` 两个唯一索引 |
| `KIT_DESKTOP_SERVER_URL` | `http://127.0.0.1:8787` | 否 | 桌面窗口要连接的地址。不写时连本机 8787。显式填写时须为不带账号、密码、查询参数或片段的 http(s) 绝对地址。GitHub 上没有 `.env.production`，发布读取仓库变量 `KIT_DESKTOP_SERVER_URL`。变量为空时安装包连接 `http://127.0.0.1:8787`，发布继续。安装包里的体验页固定打开 `http://127.0.0.1:47321/`，企业登录的回跳地址和 Web Origin 登记这个源 |
| `KIT_ADMIN_TOKENS` | 空 | 否 | 追加 `<token>:<role>`，逗号分隔。`role` 为 `admin` 或 `auditor` |
| `KIT_GATEWAY` | `auto` | 否 | `auto`、`mock` 或 `sdk`。`auto` 在有凭据时走 SDK，否则走 mock |
| `KIT_EVAL_WORKSPACES` | 空 | 否 | 评测页可浏览的 workspace 根目录，逗号分隔 |

## MongoDB 单连接串

只需填写 `KIT_MONGODB_URL`，账号与密码仍放在同一条连接串中。例如副本集的两个节点用逗号分隔，只在末尾写一次数据库名；认证库与业务库不同时显式填写 `authSource`：

```dotenv
KIT_MONGODB_URL='mongodb://kit_user:替换为实际密码@db1.example.com:3717,db2.example.com:3717/kit?replicaSet=kit-rs&authSource=admin'
```

连接层先按原 URI 构造驱动；仅本地 URI 解析失败时，自动编码可明确识别的凭据，例如密码中的 `@`、`#`、`?`、`:`、未形成合法转义的 `%`。支持单节点、副本集和 `mongodb+srv://`，不改变主机、数据库和查询参数，不因认证或网络失败重新编码或重发请求。

完整连接串须加引号，否则 `.env` 会将 `#` 后的内容当作注释，连接层无法恢复。已有合法 URI 原样兼容；混合输入中的 `%HH` 也保持原有转义语义。密码若包含字面的 `%40`，写成 `%2540`。

原始 `/` 或类似 `@主机/` 的片段可能与路径、查询参数混淆；格式有歧义时拒绝自动修复，须手动对凭据百分号编码，例如 `/` 写成 `%2F`。不要对整条连接串编码。
