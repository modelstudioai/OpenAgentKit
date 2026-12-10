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

- **事件不落库**：Provider 是 Session、Event 与消息正文的唯一权威。Kit 数据库保存目录、
  身份、索引和运营数据。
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
issuer、客户端 ID 和 API audience。关闭企业登录的生产启动须配置有效的管理员令牌。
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
除 `KIT_ENV=development` 外，`ADMIN_TOKEN=change-me` 时退出。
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
| `ADMIN_TOKEN` | 空 | 管理端 bearer token。留空使用平台注入；生产入口拒绝占位值 `change-me` |
| `KIT_ADMIN_TOKENS` | 空 | 按逗号追加裸令牌或 `token:admin`。升级前以 `token:auditor` 生效的旧令牌停用 |
| `BAILIAN_API_KEY` | 空 | 百炼凭据，仅存在于服务端 |
| `BAILIAN_BASE_URL` / `BAILIAN_WORKSPACE_ID` | 空 | 二选一，用于定位 workspace |
| `KIT_GATEWAY` | `auto` | `auto` 有凭据走 SDK、否则 mock；也可显式 `mock` / `sdk` |
| `KIT_SESSION_COOKIE_SAME_SITE` | `lax` | 同站网页或反向代理使用默认值。跨站部署可设 `none`，须使用 HTTPS，并在 `KIT_CORS_ORIGINS` 显式登记 HTTPS 网页来源。浏览器禁用第三方 Cookie 时使用同站代理 |
| `KIT_SESSION_COOKIE_NAME` | 按部署地址派生 | 同域多实例可分别指定名称。按 API 路径前缀限定 Cookie；需要隔离信任边界的实例部署到不同主机名 |
| `KIT_SSO_ENABLED` | `true` | 设为 `false` 时仅启用 Kit 成员密码登录，开发入口跳过 Keycloak 启动 |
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
| `KIT_CORS_ORIGINS` | 本地开发来源 | 跨域白名单，支持 `http://127.0.0.1:*` loopback 通配 |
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
   本地默认同时包含 `http://127.0.0.1:5173/` 和 `http://localhost:5173/`。桌面安装包固定为
   `http://127.0.0.1:47321/`。Web Origins 填写对应源，安装包是 `http://127.0.0.1:47321`。
   同时在 Kit 的 `KIT_CORS_ORIGINS` 放行部署的 Web 和 Console 源。安装包访问本机 Kit 时，默认跨域名单已包含
   `http://127.0.0.1:*`。Keycloak 默认用 RS256，使用包含 `sub`、`jti` 和 `azp` 的常规 JWT access token。
3. 为客户端添加 Audience mapper。将 Included Custom Audience 设置为 `kit-api`，
   开启 Add to access token，关闭 Add to ID token。
4. 在开发配置 `.env.development` 或生产配置 `.env.production` 中填写这三项并重启 Kit Server：

   ```dotenv
   KIT_OIDC_ISSUER=http://127.0.0.1:8080/realms/kit
   KIT_OIDC_CLIENT_ID=kit-web
   KIT_OIDC_AUDIENCE=kit-api
   ```

   issuer 须与 Keycloak 的 discovery 文档和令牌 `iss` 精确一致。HTTP 仅支持回环地址。
5. 在目标 Realm 创建员工账号后，让员工在体验页选择「企业登录」。首次登录时输入已有 Kit
   账号密码可沿用原有会话和额度，点击「跳过」会创建仅支持 SSO 的独立成员。已有绑定的员工直接进入体验页。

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

使用 Kit SDK 的脚本可以继续使用账密登录返回的 Kit Bearer。公开客户端部署中，原先直接传企业令牌的集成，
应先携带企业 Bearer 调用 `POST /api/kit/auth/oidc/exchange`，后续业务请求使用返回的 Kit Bearer。
升级前的账密令牌保留原有效期，浏览器升级后重新登录一次。

员工退出结束本次 Kit 登录。再次点击「企业登录」时，即使已有 Keycloak SSO 会话也会要求重新验证。
接入钉钉或飞书时，在 Keycloak 配置上游身份代理并将上游账号关联到已绑定的 Realm 用户，
Kit 侧继续校验同一 issuer 和 subject。

### 关闭企业登录前升级客户端

Kit Server 默认同时开放企业登录和 Kit 密码登录。关闭企业登录后，`GET /api/config` 返回
`auth.mode=member` 和 `auth.passwordLogin=true`。只接受 `auth.mode=oidc` 的旧版体验页收到 `member` 时，
会在显示登录页前报错。这包括从 `5781203c` 构建的 React Web / H5 和独立部署的 Vue 体验页，
以及内置这类 React `apps/web/dist` 产物的 Windows 与 macOS 桌面安装包。

已有部署按以下顺序切换。

1. 升级期间保持企业登录开启。升级服务端前，在实际生效的配置源设置 `KIT_SSO_ENABLED=true`，
   覆盖同一来源遗留的 `KIT_KEYCLOAK_ENABLED=false`。仓库部署中，`.env.production` 等模式文件里的
   非空设置优先于平台注入的值。确认升级后的 `GET /api/config` 返回 `auth.mode=oidc`。
2. 先发布支持 `auth.mode=member` 的 React 体验页，以及实际使用的 Vue 体验页。
   使用桌面端的员工须安装包含新版 React 体验页的桌面包。确认仍在使用的客户端均已升级后再切换服务端。
3. 在服务端配置 `ADMIN_TOKEN` 或通过 `KIT_ADMIN_TOKENS` 提供有效的管理员令牌。保持 SSO 开启，
   向 Console 实际连接的 Kit Server 发送 `GET /api/admin/identity`，仅用 `Authorization: Bearer <令牌>`
   认证。确认返回 HTTP 200 且 `data.role=admin`。验证失败时保持 SSO 开启，修复令牌配置后重新验证。
4. 验证通过后，在 `.env.development`、`.env.production` 或部署环境设置 `KIT_SSO_ENABLED=false` 并重启。
   确认 `GET /api/config` 返回 `auth.mode=member`，再用已有 Kit 账号在升级后的体验页及桌面端验证
   账密登录、历史会话和用量。重新打开 Console，用验证过的令牌登录并进入「成员管理」。

关闭期间可省略 Keycloak 参数。生产入口在缺少有效管理员令牌时会报错退出。
企业认证签发的 Kit 会话无法访问业务接口。
成员、企业绑定、历史会话和用量保留。已绑定 Kit 账号的员工可用原账号密码查看已有数据。
仅 SSO 成员在重新启用原 Realm 后可继续使用已绑定的账号。

历史配置 `KIT_AUTH_MODE=member` 沿用当前开关，`anonymous` 会导致启动失败。`KIT_OIDC_PASSWORD_LOGIN` 已退役。

### Console 企业登录

在现有的机密客户端登记 Console 的精确回调地址，同时保留员工端的回调列表。创建管理员和用户两个
Keycloak Group，并为该 Client 配置 [Group Membership mapper](https://www.keycloak.org/admin-api/protocol-mappers#group-membership)。
将 Token Claim Name 设为 `groups`，开启 Full group path 和 Add to access token。
在同一客户端启用 Service accounts roles，并为服务账号分配 `realm-management` 的只读 `view-users` 角色。
若客户端限制角色范围，在该客户端的角色范围映射中纳入同一角色。令牌的 `sub` 使用 Keycloak 用户 ID。
Keycloak 启用 Admin API audience 检查时，为该客户端添加可选 scope
[`kc-admin-api`](https://www.keycloak.org/docs/26.8.2/upgrading/)，
由 Kit 服务账号换票时申请。
Kit Server 需要能访问 Keycloak 的 Admin REST API，默认使用 issuer 对应的 `/admin/realms/<realm>`。

按部署实际地址和组路径配置以下三项，并将 Console 来源加入 `KIT_CORS_ORIGINS`。

```dotenv
KIT_OIDC_ADMIN_GROUP=/kit-admins
KIT_OIDC_USER_GROUP=/kit-users
KIT_OIDC_ADMIN_REDIRECT_URI=https://console.example.com/
```

重启后，`GET /api/config` 提供 `adminAuth`，Console 显示「企业登录」。
无组账号和用户组账号可走员工端企业登录及既有成员绑定。管理端企业登录要求管理员组。
需要同时使用两端的管理员账号加入两组。员工端 Kit 密码登录继续可用。
现有管理 Bearer 可继续调用 API。要使旧管理凭据失效，从服务端配置撤下对应令牌并重启。
跨站部署使用 HTTPS，并按部署来源设置 `KIT_SESSION_COOKIE_SAME_SITE=none`。
管理端 Cookie 作用域为服务前缀下的 `/api/admin`。新会话在空闲 12 小时或登录满 7 天时到期，
前台操作续空闲期限。Kit 在登录时读取账号状态和管理员组，复核结果最多使用 60 秒。此后管理请求、
续期和已有流会重新检查。移除管理员组、停用或删除用户会在复核时撤销管理会话。
暂时无法访问 Keycloak 管理接口时，需复核的管理请求返回可重试的 502，仍可主动退出。
退出 Console 会撤销本次 Kit 管理会话，再次点击「企业登录」时要求 Keycloak 重新验证。
从迁移 043 及更早版本升级后，现有 Console 企业登录会话需要重新登录一次。

#### 迁移旧管理主体

使用企业账号以管理员身份登录 Console，在「系统 → 成员管理」点击「迁移旧管理员数据」。
填入旧管理员 Token 的完整值。Console 在浏览器中计算旧管理员主体，服务端根据当前企业管理员会话确定接手账号。
核对草稿、已结束的操作和历史审计范围后，点击「确认迁移」。部署管理员可以通过以下 API 流程指定接手账号。

预览和确认都会向 Keycloak 核对接手账号是否存在、启用且属于管理员组。资格不足返回 403，Keycloak 暂时无法复核
返回可重试的 502。复核失败时数据仍归原主体，恢复资格后可在确认令牌到期前重试。

1. 用旧令牌调用 `GET /api/admin/identity` 取得原 `subject`。核对其草稿与操作的归属，
   并从配置对应的 Keycloak Realm 确认目标管理员的 `sub`。
2. 用管理员身份调用 `POST /api/admin/legacy-ownership/plan`，提交
   `{"legacy_subject":"<旧 subject>","keycloak_sub":"<目标 sub>"}`。
   核对返回的目标主体、`draft_ids`、`operation_ids` 与 `audit_count`。
3. 由同一管理员显式确认后，调用 `POST /api/admin/legacy-ownership/apply`，提交同样的主体，
   附加计划返回的 `plan_id` 和 `confirm_token`。内容变化或有操作待处理时返回 409，
   处理后重新生成计划。一个旧主体只迁移一次。
4. 目标账号登录 Console 后，打开原草稿并继续编辑时会绑定当前浏览器的清理凭证。迁移保留
   Operation 结果、日志与原始审计主体。确认范围之后由旧 Bearer 新建的记录仍归旧主体。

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
React 体验页默认使用 5173，Vue 体验页使用 5175。两端均登记 localhost 与 127.0.0.1 的精确回跳地址。桌面安装包另外登记
`http://127.0.0.1:47321/` 和 Web Origin `http://127.0.0.1:47321`。端口被占用时 Web 启动会报错，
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
