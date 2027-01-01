# apps/server — Kit Server

OpenAgentKit 服务端使用 NestJS 12.6.0 与 Express Adapter，向体验页提供数据面 API，
向管理端提供控制面 API。运行时使用 Node.js 24.11.0 或更新版本，支持内置 SQLite、外部 MySQL 和 PostgreSQL。

本文件面向人类读者；修改代码前请先读 [AGENTS.md](./AGENTS.md) 中的不变量和闸门。

## 它提供什么

| 面 | 前缀 | 主要内容 |
| --- | --- | --- |
| 数据面 | `/api/kit/*` | 成员登录、会话、消息与 SSE、工具审批、文件上传/下载、会话目录、用量与限额 |
| 控制面 | `/api/admin/*` | 模版与资源、YAML 资源批次、计划与确认执行、Operation、审计、成员与用量 |
| 公开配置 | `/api/config`、`/healthz` | 前端启动时读取 `apiBaseUrl` 与能力开关；健康检查 |

几个关键设计：

- **正文另存 MongoDB**：Provider 仍是 Session 与 Event 的权威。缺省连本机
  `mongodb://127.0.0.1:27017/kit`，终态消息正文写入 MongoDB；关系库只保存目录、身份、索引和运营数据。
  设为 `off` 时不回写正文，员工历史直接读云端。
- **Provider 走 Gateway**：路由不直接调用上游 SDK，`SdkGateway` 与 `MockGateway` 隔离
  Provider 变化，没有凭据时可用 mock 跑完整链路。
- **高风险动作两段式**：apply / destroy / publish / 上下架 / 删除会话先返回 plan 与确认
  令牌，缺令牌一律 `428`，服务端不代替用户确认。
- **身份与归属**。支持 OIDC 与成员登录，数据面按 `subjectId` 过滤。管理端读写都需要 `admin` 身份。

## 快速开始

在 macOS 或 Linux 上，从仓库根目录运行下面两条命令即可启动 Server 和本地 Keycloak。

```bash
pnpm install
pnpm start:dev server
```

首次运行可按引导创建 `.env.development`、生成随机 Kit 管理员令牌和配置百炼接入。
已有 `.env.development` 或旧 `.env` 会原样复用。`pnpm start:dev` 同时启动 Server、体验页与管理端。

从仓库根目录启动已构建的服务端：

```bash
pnpm start
```

`pnpm start` 读取已有的 `.env.production`。启用企业登录时，在该文件或进程环境中提供 Keycloak 的
issuer、客户端 ID 和 API audience。关闭企业登录前，先按[部署与恢复手册](../../docs/auth-delivery.md)初始化或恢复管理账号。
文件不存在时退出，不从旧 `.env` 复制，也不进入开发引导。也可以先构建再直接运行：

```bash
pnpm --filter @openagentpack/kit-server build
node apps/server/dist/bin.js
```

`pnpm start:dev` 与单独的 `pnpm --filter @openagentpack/kit-server dev` 都读取仓库根 `.env.development`。
`pnpm start:dev` 由 cross-env 设置 `KIT_ENV=development`。包级开发脚本遇到显式设置的其他模式时会退出。
`pnpm start`、`node apps/server/dist/bin.js` 与 `pnpm --filter @openagentpack/kit-server start` 读取 `.env.production`。
这三条生产入口不跟随壳层 `KIT_ENV`，也不复制旧 `.env`。读到的配置传给 `loadConfig`，不写回 `process.env`。
只有入口位于仓库 `apps/server/` 时才读取模式文件，因此 checkout 里的发行包副本不会用到仓库的 `.env.production`。
C 批次启动前移除旧静态管理员令牌，按[升级手册](../../docs/auth-delivery.md)逐个迁移脚本。
测试进程设置 `KIT_ENV_FILE=off` 后不再读取模式文件。`pnpm start` 遇到该开关会退出并要求取消它。
旧 `.env` 只在开发命令发现模式文件缺失时复制一次。

嵌入其他 Node 进程时，可从 `@openagentpack/kit-server` 或其 `/app` 子入口导入
`createApp(config)`，等待应用初始化后由宿主调用 `app.listen()` 和 `app.close()`。
独立 CLI 收到 SIGINT 或 SIGTERM 时，依次停止 HTTP 与流连接、清理会话订阅、关闭数据库。
升级会应用数据库迁移。需要回滚到较旧的服务版本时，使用该版本兼容的数据库备份。

从 `034_oidc_member_auth` 或已应用 `035_release_uncertain_drafts` 至
`038_usage_entry_identity` 的主线数据库升级时，服务按清单补齐主线迁移，再执行
`039_oidc_member_onboarding`、`040_member_cookie_sessions`、`041_update_kit_oidc_login_flows_149cd0ec`、
`042_admin_oidc_ownership`。
如果数据库已执行旧 `feat/login` 的登录迁移，服务识别原记录，只补齐缺失的主线和登录迁移。已有成员 ID、密码摘要、用户组和登录会话继续使用。

## 常用配置

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | HTTP 端口 |
| `BAILIAN_API_KEY` | 空 | 百炼凭据，仅存在于服务端 |
| `BAILIAN_BASE_URL` / `BAILIAN_WORKSPACE_ID` | 空 | 二选一，用于定位 workspace |
| `KIT_GATEWAY` | `auto` | `auto` 有凭据走 SDK、否则 mock；也可显式 `mock` / `sdk` |
| `KIT_SESSION_COOKIE_SAME_SITE` | `lax` | 同站网页或反向代理使用默认值。跨站部署可设 `none`，须使用 HTTPS，并在 `KIT_CORS_ORIGINS` 显式登记 HTTPS 网页来源。浏览器禁用第三方 Cookie 时使用同站代理 |
| `KIT_SESSION_COOKIE_NAME` | 按部署地址派生 | 同域多实例可分别指定名称。按 API 路径前缀限定 Cookie；需要隔离信任边界的实例部署到不同主机名 |
| `KIT_SSO_ENABLED` | `true` | 关闭企业登录，开发入口跳过 Keycloak 启动 |
| `KIT_MEMBER_REGISTRATION_ENABLED` | `false` | 显式开启后可在员工登录页自助注册本地员工，无需 Keycloak 验证。员工密码登录关闭时无效。仅允许受管账号的站点请保持关闭 |
| `KIT_MEMBER_PASSWORD_LOGIN_ENABLED` / `KIT_ADMIN_PASSWORD_LOGIN_ENABLED` | `true` | 独立控制员工和管理员密码登录，值为 true 或 false |
| `KIT_MACHINE_TOKENS` | 空 | 服务调用使用逗号分隔的机器 ID 和随机密钥对 |
| `KIT_OIDC_ADMIN_REDIRECT_URI` | 空 | 登记独立管理回调后才开放管理企业登录 |
| `KIT_OIDC_USER_GROUP` / `KIT_OIDC_ADMIN_GROUP` | 空 | 仅企业登录使用，空值不检查对应端的组。管理端无组即允许全体企业用户建管 |
| `KIT_OIDC_ISSUER` | 本地开发联动时自动设置 | 启用企业登录时必填。Keycloak Realm issuer，形如 `https://sso.example.com/realms/kit` |
| `KIT_OIDC_CLIENT_ID` | 本地开发联动时自动设置 | 启用企业登录时必填。在 Keycloak 登记的 OIDC 客户端 ID |
| `KIT_OIDC_CLIENT_TYPE` | `public` | `public` 由网页使用 PKCE 换令牌，`confidential` 由 Kit 后端用客户端密钥和 PKCE 换令牌 |
| `KIT_OIDC_CLIENT_SECRET` | 空 | 机密模式必填，由服务端环境注入 Keycloak 客户端的当前密钥 |
| `KIT_OIDC_REDIRECT_URIS` | 空 | 机密模式必填。填写该客户端已登记的网页回调地址，逗号分隔，每项包含协议、主机、端口及路径 |
| `KIT_OIDC_PAR_ENABLED` | `false` | 仅机密模式读取。设为 `true` 时，Kit Server 发起登录时向 Keycloak 提交 PAR |
| `KIT_OIDC_AUDIENCE` | 本地开发联动时自动设置 | 启用企业登录时必填。Kit API 的 access token audience，须与 Web 客户端 ID 不同 |
| `KIT_OIDC_LEGACY_UNBINDS_REVIEWED` | `false` | 核对旧库解绑历史并确认相关企业身份已撤权后设为 `true`，恢复未绑定身份的自助入驻 |
| `KIT_KEYCLOAK_USERS_URL` | 按 issuer 生成 | Keycloak Realm 用户管理页的完整链接，供 Console 创建用户页和成员列表的「企业登录详情」使用 |
| `KIT_KEYCLOAK_ADMIN_API_URL` | 按 issuer 生成 | Kit Server 读取当前 Realm 用户状态和组成员关系的 Admin REST API 根地址。如管理 API 单独部署，可指定同一 Realm 的 `https://sso-admin.example.com/admin/realms/kit` |
| `KIT_KEYCLOAK_HOME` | 按需下载官方发行包 | 可指定已解压的 Keycloak 目录，相对路径以仓库根为基准 |
| `KIT_KEYCLOAK_JAVA_HOME` | 优先复用兼容 Java | 可指定 Java 路径。`JAVA_HOME` 与 `PATH` 均无兼容 Java 时下载本地 Temurin 21 |
| `KIT_KEYCLOAK_ADMIN_FILE` | `.scratch/keycloak-bootstrap-admin.json` | 本地管理员 JSON，字段为 `username` 与 `password`。已有本地实例可指向现有管理员文件 |
| `KIT_DATA_DIR` | `.data` | 本地数据目录，默认 SQLite 文件位于此处 |
| `KIT_DB_DRIVER` | `sqlite` | 可选 `sqlite`、`mysql` 或 `postgres`（别名 `pg`） |
| `KIT_AGENT_ACCESS_MODE` | `enforced` | 员工智能体鉴权。已有部署可用 `prepare` 保留准备期访问并配置授权，切到 `enforced` 后按名单生效 |
| `KIT_DATABASE_URL` | 空 | 使用 MySQL 或 PostgreSQL 时填写所选数据库的连接地址 |
| `KIT_MONGODB_URL` | `mongodb://127.0.0.1:27017/kit` | 消息正文存储的单连接串，须包含数据库名；设为 `off` 则不回写，员工历史直接读云端。可明确识别的未编码凭据由连接层处理，整条连接串加引号 |
| `KIT_SESSION_RECONCILE_ENABLED` | `true` | 会话消息正文补同步定时任务。未配置 MongoDB 时不启动 |
| `KIT_SESSION_RECONCILE_TZ` | `Asia/Shanghai` | 会话消息正文补同步定时任务使用的时区，默认北京时间。开始和结束时刻按它计算 |
| `KIT_SESSION_RECONCILE_START_AT` | `00:00` | 每天开始执行的时刻，格式 `HH:mm` |
| `KIT_SESSION_RECONCILE_UNTIL` | `06:00` | 窗口结束时刻，不能跨过当天午夜。前三分之二优先核对待再核、未同步和近一天会话，后三分之一核对其余主会话 |
| `KIT_SESSION_RECONCILE_CONCURRENCY` | `50` | 定时任务并发数量限制。必须是正整数 |
| `KIT_CORS_ORIGINS` | 本地开发来源 | 跨域白名单，支持 `http://127.0.0.1:*` loopback 通配 |
| `KIT_PUBLIC_BASE_URL` | 空 | 跨域部署时覆盖前端 `apiBaseUrl`，不是百炼回调地址 |
| `KIT_EVAL_WORKSPACES` | 空 | 管理端评测浏览的 workspace 根目录，逗号分隔 |

变量放在哪一份文件、桌面壳如何读取公开地址，见 [配置文件说明](../../docs/configuration.md)。
限制参数见 `src/config.ts` 与根 `.env.example`。凭据不会下发浏览器，也不会写进日志。
`.env.example` 只作为模板，启动时不读取。

已有部署先用 `KIT_AGENT_ACCESS_MODE=prepare` 启动并升级数据库。在 Console 的「智能体管理」
列表中，通过操作栏的「权限管理」配置个人或组授权，用实际员工账号核对预期档位。切换时停止准备模式实例和旧 SSE，
由 `enforced` 实例承接员工请求。新部署默认按授权名单开放，缺少授权的条目隐藏。
回退服务版本时先暂停员工侧入口，保留授权数据，并在恢复员工流量前复验鉴权模式。

### 接入已有 Keycloak

Kit 和员工浏览器需要能访问同一个 Realm issuer。本地自动配置见[开发时联动启动](#开发时联动启动)。
如需单独启动开发实例，可用官方镜像。先在当前 shell 导出临时管理员密码 `KC_BOOTSTRAP_ADMIN_PASSWORD`，然后运行下面的命令。

```bash
docker run --rm --name kit-keycloak \
  -p 127.0.0.1:8080:8080 \
  -v kit-keycloak-dev:/opt/keycloak/data \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin \
  -e KC_BOOTSTRAP_ADMIN_PASSWORD \
  quay.io/keycloak/keycloak:26.8.2 start-dev
```

开发容器使用命名卷保留 Realm 与用户。生产使用固定版本镜像、`start`、独立数据库及 HTTPS
issuer。部署说明见 [Keycloak Docker 快速开始](https://www.keycloak.org/getting-started/getting-started-docker)
和 [生产配置](https://www.keycloak.org/server/configuration-production)。

1. 创建或选用 Realm 和 OpenID Connect 客户端，启用 Standard flow 和 PKCE S256。
   公开客户端关闭 Client authentication，机密客户端开启并使用 Client ID and Secret。
   关闭 Direct access grants 与 Implicit flow。
2. 客户端的 Valid redirect URIs 填写体验页的准确地址，含路径，省略查询和片段。浏览器体验页按实际源登记，
   本地默认同时包含 `http://127.0.0.1:5173/` 和 `http://localhost:5173/`。桌面与 Web 使用相同员工站点时复用已登记的回调和 Web Origins。
   在 Kit 的 `KIT_CORS_ORIGINS` 放行实际 Web 和 Console 源。Keycloak 默认用 RS256，使用包含 `sub`、`jti` 和 `azp` 的常规 JWT access token。
3. 为客户端添加 Audience mapper。将 Included Custom Audience 设置为 `kit-api`，
   开启 Add to access token，关闭 Add to ID token。
4. 在开发配置 `.env.development` 或生产配置 `.env.production` 中填写这三项并重启 Kit Server：

   ```dotenv
   KIT_OIDC_ISSUER=http://127.0.0.1:8080/realms/kit
   KIT_OIDC_CLIENT_ID=kit-web
   KIT_OIDC_AUDIENCE=kit-api
   ```

   issuer 须与 Keycloak 的 discovery 文档和令牌 `iss` 精确一致。HTTP 仅支持回环地址。
5. 在目标 Realm 创建员工账号后，让员工在体验页选择「企业登录」。通过准入的已有绑定直接进入。
   允许自助入驻时，开启员工密码可验证原账号并沿用其会话和额度，或「直接进入」创建无密码独立账号，后续无法与其他账号合并。取消不会建号。
   关闭员工密码时自动建立无密码成员。员工密码开启时可在「账号与安全」为当前成员选择未占用的用户名并设置密码，成员 ID 不变。

在 Console 成员列表点击「企业登录详情」，或点击创建用户页中的 Keycloak 链接，都会原样打开
`auth.oidc.adminUsersUrl` 指定的 Realm 用户管理页。默认地址沿用 `KIT_OIDC_ISSUER` 的域名、端口和路径前缀。
如果 Keycloak 配置了独立管理域名或管理入口，在 Kit Server 设置 `KIT_KEYCLOAK_USERS_URL` 指向完整用户管理页，例如
`"https://sso-admin.example.com/admin/master/console/#/kit/users"`。在 `.env.development` 或 `.env.production` 中用引号保留 `#` 后的路由。

机密客户端沿用已登记的**网页回调地址**。例如网页在 `https://chat.example.com/kit/`，
为 Kit Server 增加以下配置，并从 Keycloak 客户端 Credentials 页获取密钥，通过环境注入
`KIT_OIDC_CLIENT_SECRET`。若同时使用 React 和 Vue，把两个实际回调地址分别登记到 Keycloak 和 Kit。

```dotenv
KIT_OIDC_CLIENT_TYPE=confidential
KIT_OIDC_REDIRECT_URIS=https://chat.example.com/kit/
```

网页向 Kit 的 `oidc/start` 发起登录，Keycloak 登录成功后仍返回该网页。网页将授权码交给
`oidc/complete`，Kit 用 `client_secret_basic` 和 PKCE 向配置好的 Realm 换令牌。
机密登录需要 Keycloak 返回 RS256 签名的 ID Token，受众只包含 `KIT_OIDC_CLIENT_ID`。
Kit 核对本次登录的 `nonce`，并确认 ID Token 和 Access Token 对应同一个用户。
首次建号的资料优先取自 ID Token，缺失时从同一 Realm 的 UserInfo 补齐。
需要返回用户名、显示名或邮箱时，可在 Keycloak 客户端关联相应的默认 `profile`、`email` scopes，
并在映射中启用允许返回的字段。Kit 只采用已验证的邮箱。
升级时，尚未换码的机密登录须重新发起。
客户要求 [PAR](https://www.rfc-editor.org/rfc/rfc9126.html) 时，为 Kit Server 设置
`KIT_OIDC_PAR_ENABLED=true`，并使用支持 PAR 的体验页版本。Kit 从 Realm 的 OIDC 发现文档读取同一
Realm 下的 `pushed_authorization_request_endpoint`，用相同的客户端密钥提交授权参数。
启用后，只有 PAR 成功才返回跳转地址。端点缺失或客户端认证失败会在发起登录时返回错误。
Keycloak 报客户端认证失败时，核对 Client authentication、客户端 ID、密钥及其轮换时间。
跨域访问时，在 `KIT_CORS_ORIGINS` 中登记网页来源，并按上表配置 Cookie。

Console 成员列表的「绑定状态」列展示各成员在当前 Realm 的绑定情况。
管理员可在已绑定成员的操作栏点击「解除绑定」，确认后该企业身份的 Kit 访问立即撤销。
恢复时，管理员核实目标成员和当前 Realm 的 `sub`，调用
`PUT /api/admin/members/:memberId/oidc-binding`，请求体为 `{"sub":"<Keycloak 用户 ID>"}`，
再让员工重新发起企业登录。

网页通过 Kit HttpOnly Cookie 使用成员接口，刷新通过 `GET /api/kit/auth/me` 恢复。
新会话空闲 12 小时或登录满 7 天时到期。管理员解绑会撤销相应企业绑定建立的会话；
同一成员通过密码建立的会话可以继续使用。只在 Keycloak 退出或禁用用户时，既有 Kit 会话独立到期。

员工登录须声明 `X-Kit-Session: cookie`。Public 客户端只在企业准入和换票环节使用企业 Bearer。Kit 签发 HttpOnly Cookie，业务请求另带 `X-Kit-Session-Id`，仅首次 GET 恢复可以省略公开标识。
原 Kit Bearer 停止使用。既有有效的人员 Cookie 可在原地址、作用域和配置不变时恢复。

员工退出结束本次 Kit 登录。再次点击「企业登录」时，即使已有 Keycloak SSO 会话也会要求重新验证。
接入钉钉或飞书时，在 Keycloak 配置上游身份代理并将上游账号关联到已绑定的 Realm 用户，
Kit 侧继续校验同一 issuer 和 subject。

### Console 登录与迁移

先升级客户端和 A 批次，再以 B 批次启用按端登录。密码方式只查本地账号，按部署开关拒绝新登录。Console 以管理 Cookie 登录。关闭 SSO 前先验证管理员本地密码并核对员工是否还有可用凭据。已建立的企业会话在 SSO 关闭后不能继续访问业务。

复用 Public 或 Confidential 客户端，保留原员工回调，登记精确的 Console 回调，并将其来源加入 `KIT_CORS_ORIGINS`。Public 使用 PKCE，按需登记 Web Origins。仅启用分组检查的部署需要以 Group Membership mapper 在 access token 输出完整路径数组 `groups`。配置示例见 [.env.example](../../.env.example)。

从 A 保留的机密双组部署继续核对管理员状态和组，须保持原服务账号 view-users、Admin REST API 连通性及所需的 kc-admin-api scope。其余新策略仅登录时检查组。无管理员组的部署一旦开放管理企业登录，任意通过认证的企业身份都可自动获得管理账号。

#### 迁移旧管理主体

使用当前管理账号在成员管理中预览和确认旧主体。脚本可向 `POST /api/admin/legacy-ownership/plan` 和 `/apply` 指定稳定 `admin_id`，旧双组模式也可用 `keycloak_sub`。详情见[交付手册](../../docs/auth-delivery.md)。

### 升级有历史解绑的旧库

旧版解绑会删除绑定，审计只记录 Kit 成员 ID。数据库有这类历史审计时，Kit 暂停未绑定企业身份的
自助绑定和建号，返回 `403 member_not_bound`。管理员可核实其 Keycloak 用户 ID 后使用现有成员绑定接口授权。

恢复自助入驻前，根据历史绑定备份和 Keycloak 记录核对旧解绑，禁用仍需撤权的企业账号或撤掉其 Kit
客户端访问权限，并确认已有的 access token 已失效。核对完成后为 Kit Server 设置
`KIT_OIDC_LEGACY_UNBINDS_REVIEWED=true` 并重启。当前版本保留企业身份的解绑记录，仅管理员可恢复该身份的 Kit 绑定。

### 开发时联动启动

macOS / Linux 的开发入口在未指定外部 Realm 时准备本地 Keycloak。
Keycloak 监听 `127.0.0.1:8180`，自动创建缺失的 `kit` Realm 和 `kit-web` 客户端。
客户端使用 PKCE S256 与 `kit-api` audience。Web 与本地 Keycloak 共用 `KIT_WEB_DEV_PORT`，
React 体验页默认使用 5173，Vue 体验页使用 5175。两端均登记 localhost 与 127.0.0.1 的精确回跳地址。桌面开发窗口复用 React 回调，安装包使用客户站点回调。端口被占用时 Web 启动会报错，
可在 `.env.development` 或启动命令中指定其他端口。首次启动会登记对应地址，后续启动也会补齐已有本地客户端
的回跳地址和 Web Origin。

首次运行用 `curl` 从 GitHub 下载固定版本的 Keycloak（约 166 MiB），通过 SHA-256 校验后用
`tar` 解压。已有 Java 17、21 或 25 会被复用。macOS 和使用 glibc 的 Linux 在 x64 / arm64 上
没有兼容 Java 时会下载 Temurin 21。
发行包、下载的 Java 和 Keycloak 数据保存在 Git 忽略的 `.scratch/keycloak/`。
本地管理员凭据生成在 `.scratch/keycloak-bootstrap-admin.json`，权限为 `0600`。
重启时复用这些文件以及已有的 Realm 和客户端。

已有本地实例可在 `.env.development` 指定包含 `bin/kc.sh` 的 `KIT_KEYCLOAK_HOME`、回环 issuer 和
`KIT_KEYCLOAK_ADMIN_FILE`，以便启动时查询和补齐资源。接入独立部署的 Keycloak 时，填写完整 OIDC 连接参数。

Realm 就绪后以 `tsx watch` 启动 Kit Server。在 Keycloak 创建员工账号后即可体验首次登录。
源码热重启只重启 Kit，退出开发命令会结束本次启动的 Keycloak 进程。

### 选择数据库

也可以用 `$kit-database` 让 coding agent 按项目配置接入数据库并核对启动结果。[数据库接入 Skill](../../assets/skills/kit-database/SKILL.md)

默认启动使用 `KIT_DATA_DIR/kit.sqlite`。未设置时，仓库内启动使用仓库根 `.data`。
升级前包级 dev 的当前目录是 `apps/server`，相对路径会落到包目录下。开发启动发现该旧目录已有 `kit.sqlite`、
而本次打开的是另一个目录时，打印两处路径，不会自动搬库；新库已经存在时同样提示。生产启动不提示。
如需外部数据库，先创建 Kit 专用库，并授予连接账户
在该库中建表和读写的权限。在 `.env.development`、`.env.production` 或服务端进程环境中设置以下一组变量，重启后会在所选库中初始化表结构。

MySQL 8.4 使用 InnoDB。

```dotenv
KIT_DB_DRIVER=mysql
KIT_DATABASE_URL=mysql://kit_user:password@127.0.0.1:3306/kit
```

PostgreSQL 默认连接 5432 端口。

```dotenv
KIT_DB_DRIVER=postgres
KIT_DATABASE_URL=postgresql://kit_user:password@127.0.0.1:5432/kit
```

用户名和密码含 URL 保留字符时需要百分号编码。两种外部连接均可追加 `?ssl=true` 开启 TLS 并校验服务端证书。
每个服务实例使用所选库中自己的数据。

### MongoDB 消息正文连接

只填写 `KIT_MONGODB_URL`，无需独立的用户名或密码配置项。已有已编码 URI 原样兼容；可明确识别的密码特殊字符在连接层自动处理。完整连接串加引号，避免 `.env` 将 `#` 后的内容截断。副本集、认证库示例与歧义字符限制见[配置文件说明](../../docs/configuration.md#mongodb-单连接串)。

### 维护表结构

当前表结构统一在[实体目录](src/entity/tables/)维护。表名、列属性、主键、索引、外键和检查约束以 TypeORM 装饰器声明。例如给成员表增加可空的备注字段，只需在 `KitMembersEntity` 添加以下属性。

```ts
@Column("text", { nullable: true })
declare remark: string | null;
```

从仓库根目录运行 `pnpm start:dev server`。开发服务在启动和 Entity 文件保存后检查结构差异。上例的可空列会自动生成一个新版本并写入迁移清单，然后服务启动，在配置的开发库上应用该版本。相同结构再次保存或重启会沿用已登记的版本。新增表时，在 `src/entity/tables/index.ts` 登记实体类。

提交前审核三库的升级步骤，将 Entity、迁移清单、版本快照和需要的显式步骤一起提交。可以运行以下命令校验这些文件。

```bash
pnpm --filter @openagentpack/kit-server db:check
```

构建、类型检查、测试和 OpenAPI 生成通过 `db:render` 核对已登记的版本，将三库产物写入本地的 `migrations/generated/`。缺少版本时这些命令会报告结构差异。
可用 `pnpm --filter @openagentpack/kit-server db:entities` 只读核对实体声明和方言映射。
构建后的 `dist/migrations/` 提供三库迁移 SQL 和结构快照。部署启动时，服务自动执行所选库待处理的
迁移，并登记结果。

新增表、可空列、带常量默认值的非空列和普通索引可由工具生成。
改名、改类型、删除或回填旧数据时，需要写明旧数据的处理方式。准备好步骤文件后运行 `pnpm --filter @openagentpack/kit-server db:generate --name <变更名> --steps <JSON 路径>`。JSON 的 `steps` 按顺序列出步骤。
每步填写 `kind`（`ddl` 或 `data`）及 `sqlite`、`mysql`、`postgres` 三个 SQL 字段。
MySQL 的每个 DDL 步骤只写一条原子语句。SQLite 需要重建被外键引用的表时，在 JSON 顶层设置
`sqliteRebuild: true`，迁移将在提交前检查外键。

三库按 [迁移清单](src/store/migration-manifest.json) 的条目顺序执行。原有 36 条在
[history/](src/store/migrations/history) 中逐条保存。生成命令会将新版本追加到同一份清单，并在
[versions/](src/store/migrations/versions) 保存版本快照和显式步骤。Store 在迁移锁下识别全新空库，通过 TypeORM 的方言驱动根据当前 Entity 元数据建表、写入产品初始数据，并登记已覆盖的版本。
已有库根据已完成的迁移 ID 逐版升级，数据回填或转换使用对应的历史步骤。产品初始数据变更时，同时更新空库的初始记录和旧库的数据迁移。

每张业务表在 `src/entity/tables/` 中有一个手写的 `@Entity` 类，列类型、可空性、主键和默认值写在对应属性的 TypeORM 装饰器上。JSON 文本列保留字符串属性。Store 将这些类直接注册为 TypeORM DataSource 的实体。每个连接独立解析列的物理类型、长度和排序规则；MySQL 保留生成列、前缀索引和表级排序规则。SQLite 复用 `node:sqlite` 连接，MySQL 和 PostgreSQL 复用已有池。
业务 Service 通过 Store 提供的 TypeORM EntityManager 访问实体。分页、统计和带条件的更新使用 QueryBuilder，同一事务内的操作共用连接。
TypeORM 的 `synchronize` 和 `migrationsRun` 均关闭。

## 代码结构

```text
src/app.ts          Nest 应用工厂
src/bin.ts          进程入口
src/config.ts       环境变量解析与校验
src/controller/     管理端、员工端及公开端点，按业务组织路由 Schema 与响应映射
src/http/           共享请求管线、路由装饰器、SSE 传输与 OpenAPI 生成
src/service/admin/  管理端用例，如目录管理、成员管理与资源发布
src/service/staff/  员工端用例，如已上架智能体查询与本人会话操作
src/service/shared/ 跨用例共用的业务类和规则，如附件挂载、会话状态推导、限额与确认闸门
src/entity/         一表一类的实体定义与三库 TypeORM 映射
src/store/          三库连接、SQL 执行、实体查询、事务与迁移
src/gateway/        bailian/ 和 mock/ 实现 Provider，shared/ 维护共享转换与 YAML 发布适配
src/module/         Nest 与 Express 应用、Controller 注册、配置与服务依赖装配
src/utils/          注入令牌、密码与签名、UTC 日期、事件缓存、限流和指标
tests/              路由、Gateway 合同、服务与恢复场景
openapi.json        由 Controller 元数据与 Zod Schema 生成，供文档站同步
```

业务调用从 Controller 进入 Service。Service 通过实体读写数据，在业务操作中划定事务。会话索引、审计、模版版本和额度计量等共用能力位于 `service/shared/`。
Nest 使用 `@Inject(StoreDatabase)` 提供同一数据库实例，远端访问经 Gateway。

## 验证

```bash
pnpm --filter @openagentpack/kit-server typecheck
pnpm --filter @openagentpack/kit-server test
pnpm gen:openapi          # 改了路由后重新生成 openapi.json
```

真实 Cloud 验证默认跳过，使用 `KIT_LIVE=1` 显式开启。smoke、cleanup 与 record 默认读取仓库根 `.env.development`，
`KIT_ENV=production` 时改读 `.env.production`。相对路径相对仓库根，非空文件值覆盖 shell。测试资源使用唯一前缀并在结束后清理。

## 相关文档

- [服务端不变量与闸门](./AGENTS.md)
- [接口与 op 对照表](../../docs/interfaces.md)
- [SSE 帧、重连与错误模型](../../docs/protocol.md)
- [进程与分层](../../docs/architecture.md)
- [验收矩阵](../../docs/validation.md)
