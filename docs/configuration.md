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
| `KIT_SESSION_MESSAGE_SYNC_MODE` | `stream` | 否 | `stream` 或 `webhook`。缺省 `stream`：本地实时流看见主会话结束就入队，由调度器写入 MongoDB。未知值拒绝启动 |
| `KIT_WEBHOOK_PUBLIC_URL` | 空 | `webhook` 模式必填 | 百炼终态回调的公网地址。自动登记要求 `webhook` 模式和真实百炼网关。管理端不能改写，`stream` 模式忽略这一项 |
| `KIT_WEBHOOK_SIGNING_SECRET` | 空 | 可选 | 已登记回调的 `whsec_` 签名密钥，仅服务端持有。显式设置后跳过自动登记。启用后台设备时，也可独立用于验签唤醒设备核对 |
| `KIT_DEVICE_WORKER_DIR` | 空 | 否 | 后台设备服务的私有侧库目录。空或 `off` 关闭，其他值按服务进程工作目录解析。与设备本机状态目录分开 |
| `KIT_DEVICE_JOB_TTL_MS` | `86400000` | 否 | 仅后台设备服务开启时生效。Kit 设备任务时限，取 30000 至 86400000 之间的整数毫秒 |
| `KIT_MONGODB_URL` | `mongodb://127.0.0.1:27017/kit` | 否 | 唯一的 MongoDB 连接配置，必须包含数据库名。可明确识别的未编码凭据由连接层处理，完整连接串加引号；限制见下文。缺省连本机。设为 `off` 则不回写正文，员工历史直接读云端。集合固定 `kit_session_messages`，启动后创建 `sessionId` + `ordinal` 和 `sessionId` + `eventId` 两个唯一索引 |
| `KIT_SESSION_RECONCILE_ENABLED` | `true` | 否 | 会话消息正文补同步定时任务。只能是 `true` 或 `false`。未配置 MongoDB 时不启动 |
| `KIT_SESSION_RECONCILE_TZ` | `Asia/Shanghai` | 否 | 会话消息正文补同步定时任务使用的时区，默认北京时间。`START_AT` 和 `UNTIL` 都按这个时区计算，不跟服务器本地时区。填写时区名，例如 `Asia/Shanghai` |
| `KIT_SESSION_RECONCILE_START_AT` | `00:00` | 否 | `HH:mm`。每天开始执行的时刻 |
| `KIT_SESSION_RECONCILE_UNTIL` | `06:00` | 否 | `HH:mm`。必须晚于开始时刻。窗口不能跨过当天午夜。到点停止取新会话，已入队任务继续做完。窗口前三分之二优先核对待再核、未同步和近一天会话；切段后继续处理未完成的前三类，同时为其余主会话保留批次配额。默认窗口下切段点是 `04:00` |
| `KIT_SESSION_RECONCILE_CONCURRENCY` | `50` | 否 | 定时任务并发数量限制。必须是正整数 |
| `KIT_WEB_ROOT` | 空 | 否 | 可选员工静态站点目录。发行包使用 `sites/web` 的绝对路径，默认仅 API。见[部署说明](./desktop-deployment.md) |
| `KIT_DESKTOP_SERVER_URL` | 空 | 生产桌面必填 | 客户员工站点 HTTPS 入口，禁止账号、密码、查询参数和片段。生产文件不存在时才读取环境变量。开发时留空使用 Vite 同源代理，可另设开发 API 地址 |
| `KIT_GATEWAY` | `auto` | 否 | `auto`、`mock` 或 `sdk`。`auto` 在有凭据时走 SDK，否则走 mock |
| `KIT_EVAL_WORKSPACES` | 空 | 否 | 评测页可浏览的 workspace 根目录，逗号分隔 |

## 后台设备与宿主策略

配置 `KIT_DEVICE_WORKER_DIR` 后，服务端启用[后台设备接口](./interfaces.md#独立设备与任务)，
并在该目录使用独立的 `device-queue.sqlite` 和所有者锁 `device-scheduler.sqlite`。此设置不增加前端公开配置字段或设备页面。
设备侧库独立于主数据库与 MongoDB，使用单一实例的持久目录。渠道送达账本由接力宿主另行指定文件并管理。
设备侧的配对令牌和待交结果放在设备自己的私有目录，详见[安装和授权](./device-workers.md)。

设备回调与消息副本分开启用。设备服务已开启且有签名密钥时，`POST /api/kit/webhooks/bailian`
可接收已验签的终态通知，不要求启用 MongoDB。使用 `stream` 模式时需另行登记对应回调并配置密钥。
没有签名通知时，设备服务仍可通过补查核对 MA 的原始待办。Kit 任务时限不代表云端保证保留待办的时长。

设备别名、专属触发词、联系人白名单和消息回传策略由可信宿主提供，不从 Kit 环境变量推断。
接入方通过 `createApp(config, extensions, { deviceRouting })` 绑定路由策略。无路由策略时，多台设备首次派单
须指定一台。服务端核实身份后以 `createDeviceHost(app, { owner, workspace })` 绑定 Kit 成员和工作空间，
接力侧再用 `connectDeviceChannel(host, binding, adapter, policy, { file })` 接入渠道和本方账本。
配置后台设备不改变已有页面本机工具的授权。用途和权限见[宿主接入](./device-workers.md#渠道接入)。

## MongoDB 单连接串

只需填写 `KIT_MONGODB_URL`，账号与密码仍放在同一条连接串中。例如副本集的两个节点用逗号分隔，只在末尾写一次数据库名；认证库与业务库不同时显式填写 `authSource`：

```dotenv
KIT_MONGODB_URL='mongodb://kit_user:替换为实际密码@db1.example.com:3717,db2.example.com:3717/kit?replicaSet=kit-rs&authSource=admin'
```

连接层先按原 URI 构造驱动；仅本地 URI 解析失败时，自动编码可明确识别的凭据，例如密码中的 `@`、`#`、`?`、`:`、未形成合法转义的 `%`。支持单节点、副本集和 `mongodb+srv://`，不改变主机、数据库和查询参数，不因认证或网络失败重新编码或重发请求。

完整连接串须加引号，否则 `.env` 会将 `#` 后的内容当作注释，连接层无法恢复。已有合法 URI 原样兼容；混合输入中的 `%HH` 也保持原有转义语义。密码若包含字面的 `%40`，写成 `%2540`。

原始 `/` 或类似 `@主机/` 的片段可能与路径、查询参数混淆；格式有歧义时拒绝自动修复，须手动对凭据百分号编码，例如 `/` 写成 `%2F`。不要对整条连接串编码。
