---
name: kit-keycloak
description: "为 OpenAgentKit 员工端和 Console 接入 Keycloak OIDC。适用于联动启动本地 Keycloak、接入已有 Realm、配置成员绑定及管理员和用户两组权限，以及验证企业登录。"
---

# 为 Kit 接入 Keycloak 登录

Kit Web 通过 Keycloak 的授权码与 PKCE S256 登录。Kit Server 校验该 Realm 签发的
access token，并用 `(iss, sub)` 找到对应的 `member_id`。公开客户端通过
`POST /api/kit/auth/oidc/exchange` 换取 Kit 会话；机密客户端由 Kit Server 兑换授权码。
网页使用 HttpOnly Cookie，脚本可使用 Kit Bearer。

先核对当前仓库的 `.env.example`、`apps/server/README.md` 和实际运行的 Kit 服务。
开发入口读取 `.env.development`，生产入口读取 `.env.production`。环境变量也可由部署平台注入。
复用相应的环境配置，按接入方式调整认证相关项。凭据通过本地配置或部署环境注入，
示例和交付记录使用占位符。

## 登录模式

Kit Server 默认同时开放企业登录和 Kit 成员密码登录。在 `.env.development`、`.env.production` 或部署环境
设置 `KIT_SSO_ENABLED=false` 并重启，员工端只接受 Kit 成员密码，Console 使用管理员令牌。
关闭期间可省略 Keycloak 配置。`GET /api/config` 返回 `data.auth.mode: "member"` 和 `data.auth.passwordLogin: true`。

旧变量 `KIT_KEYCLOAK_ENABLED` 继续有效。同一来源有两个值时，优先读取非空的 `KIT_SSO_ENABLED`。
成员、企业绑定、历史会话和用量随原数据库保留。关闭期间，已绑定的员工可用原 Kit 账号密码继续访问，
仅 SSO 成员需要重新启用原 Realm 才能使用已绑定的账号。
历史配置 `KIT_AUTH_MODE=member` 沿用当前开关，设置 `anonymous` 时服务拒绝启动。`KIT_OIDC_PASSWORD_LOGIN` 已退役。

旧库有历史解绑审计时，未绑定的企业身份须由 Kit 管理员绑定。根据历史绑定记录和 Keycloak 核对
仍需撤权的账号，确认其无法再取得 Kit 登录凭据且已有令牌已失效后，可设置
`KIT_OIDC_LEGACY_UNBINDS_REVIEWED=true` 并重启 Kit Server，恢复自助入驻。

## 本地联动启动

macOS 或 Linux 上，安装项目依赖后在仓库根目录运行 `pnpm start:dev server`。
需要同时打开体验页和 Console 时运行 `pnpm start:dev`。公开客户端省略 `KIT_OIDC_ISSUER` 时，
开发脚本会自动准备本地 Keycloak，
创建或复用 `kit` Realm 和 `kit-web` 客户端。默认 issuer 为
`http://127.0.0.1:8180/realms/kit`，API 受众为 `kit-api`。

首次下载使用 `curl` 和 `tar`，需要访问 GitHub Releases。脚本会复用兼容的 Java，
并在支持的系统上按需下载 Temurin 21。运行数据保存在 `.scratch/keycloak/`，
本地 Keycloak 管理员凭据由脚本生成到 `.scratch/keycloak-bootstrap-admin.json`。
重启会复用已有 Realm、客户端和用户。

### 使用预置发行包

将已解压的 Keycloak 目录放在本地并让 `KIT_KEYCLOAK_HOME` 指向包含 `bin/kc.sh` 的目录。
如需指定随包提供的 Java，配置 `KIT_KEYCLOAK_JAVA_HOME` 指向包含 `bin/java` 的目录。
这两个变量的相对路径从仓库根目录解析。

```dotenv
KIT_KEYCLOAK_HOME=vendor/keycloak
# KIT_KEYCLOAK_JAVA_HOME=vendor/java
```

复用已初始化的本地实例时，可用 `KIT_KEYCLOAK_ADMIN_FILE` 指定该实例的管理员 JSON
文件，字段为 `username` 和 `password`。

## 接入已有 Keycloak

1. 在目标 Realm 选用 OpenID Connect 客户端，例如 `kit-web`。启用 Standard flow 和
   PKCE S256，关闭 Direct access grants 和 Implicit flow。默认公开客户端关闭 Client
   authentication。机密客户端开启 Client authentication，并选择 Client ID and Secret。
2. 将体验页实际访问的协议、域名、端口与路径登记到 Valid redirect URIs，Web Origins
   配置对应的源。桌面安装包的体验页固定为 `http://127.0.0.1:47321/`，Valid redirect URIs
   增加这一条，Web Origins 增加 `http://127.0.0.1:47321`。开发窗口使用体验页自己的地址，
   例如 `http://localhost:5173/`。前端与 Kit Server 跨域部署时，在 `KIT_CORS_ORIGINS` 放行实际的
   Web 和 Console 源。
3. 添加 Audience mapper，在 Included Custom Audience 填入 `kit-api`，并启用
   Add to access token。使用 Kit 支持的 RS256 签名 JWT access token。
4. 将以下变量填入 Kit 配置，按实际 Realm 和客户端修改。issuer 必须与 OIDC 发现文档
   中的 `issuer` 一致，使用 HTTPS，回环地址支持 HTTP。从本地联动切换到独立实例时，
   移除 `KIT_KEYCLOAK_HOME`。

   ```dotenv
   KIT_OIDC_ISSUER=https://sso.example.com/realms/kit
   KIT_OIDC_CLIENT_ID=kit-web
   KIT_OIDC_AUDIENCE=kit-api
   ```

   认证配置变更后重启当前工作区的 Kit Server。

5. 若使用机密客户端，设置 `KIT_OIDC_CLIENT_TYPE=confidential`，从客户端 Credentials 页取得密钥，
   通过 Kit Server 的 `KIT_OIDC_CLIENT_SECRET` 注入。`KIT_OIDC_REDIRECT_URIS` 填写已经登记的
   **网页回调地址**，多个地址用逗号分隔，例如 `https://chat.example.com/,https://vue.example.com/`。
   登录时网页把授权码交给 Kit 的 `oidc/complete`，由后端用客户端密钥与 PKCE 校验值向 Keycloak
   换令牌。刷新网页继续使用 Kit 会话。实际来源还需列入部署的 `KIT_CORS_ORIGINS`。
   使用 RS256 签名 ID Token，受众只包含 `KIT_OIDC_CLIENT_ID`。Kit 校验本次登录的 `nonce`，
   并要求 ID Token 和 Access Token 的用户标识一致。
   首次建号优先使用 ID Token 里的资料，缺失时向同一 Realm 的 UserInfo 补查。可通过默认
   `profile`、`email` scopes 和相应映射配置允许返回的字段。邮箱须由 Keycloak 标记为已验证。
   Realm 要求 PAR 时，同时部署支持 PAR 的体验页并在 Kit Server 设置 `KIT_OIDC_PAR_ENABLED=true`。
   确认该 Realm 的 OIDC 发现文档公布了本 Realm 下的 `pushed_authorization_request_endpoint`。
   发起成功的授权 URL 携带 `client_id` 和 `request_uri`，`state` 在 Kit 响应中单独返回。

## 为 Console 启用企业登录

员工端和 Console 可共用同一个机密 Client。在同一 Client 的 Valid redirect URIs 登记独立的
Console 回调地址，保留现有员工端回调。创建管理员和用户两个 Group，添加 Group Membership
mapper。将 Token Claim Name 设为 `groups`，开启 Full group path 和 Add to access token。
为此客户端启用 Service accounts roles，并将 `realm-management` 的 `view-users` 授予服务账号。
客户端限制角色范围时，把同一角色加入客户端角色范围。令牌的 `sub` 使用 Keycloak 用户 ID。
Keycloak 启用 Admin API audience 检查时，将 `kc-admin-api` 添加为该客户端的可选 scope。
Kit Server 默认从 issuer 访问同一 Realm 的 Admin REST API。管理接口使用独立域名时，通过
`KIT_KEYCLOAK_ADMIN_API_URL` 填写该 Realm 的 API 根地址，例如 `https://sso-admin.example.com/admin/realms/kit`。
按实际地址与 Group 路径填写以下配置。

```dotenv
KIT_OIDC_ADMIN_GROUP=/kit-admins
KIT_OIDC_USER_GROUP=/kit-users
KIT_OIDC_ADMIN_REDIRECT_URI=https://console.example.com/
```

在 `KIT_CORS_ORIGINS` 放行 Console 的实际来源。重启后，通过 `/api/config` 检查
`data.adminAuth.redirectUri`。Console 企业登录要求管理员组，员工端企业登录允许无组账号和
用户组账号。需要访问两端的管理员账号加入两组。员工端的 Kit 密码登录同时开放。
管理员登录后获得 Kit 会话，空闲 12 小时或登录满 7 天时到期。网页前台操作可续空闲期限。
Kit 在登录时复核管理员组及用户状态，结果最多使用 60 秒。验证撤权时，将测试用户移出管理员组，
等待 60 秒后确认原会话失效。停用和删除用户同样会在复核时撤销会话。升级前的旧会话需重新登录一次。
现有管理 Bearer 继续可调用管理 API。需要把旧令牌主体的草稿、操作和审计迁移给企业管理员时，
先核对旧 `subject` 和目标 Keycloak `sub`，再按服务端 README 完成迁移计划与显式确认。

## 绑定成员与验收

1. 在 Keycloak 的目标 Realm 准备员工账号。允许自助入驻时，员工首次从体验页发起企业登录会看到
   「绑定已有账号」。有 Kit 本地账号的员工输入其用户名和密码即可沿用原成员及其会话和额度。
   点击「跳过」会创建独立的仅 SSO 成员。两种选择都绑定当前企业身份，后续无需再次绑定。
2. 使用实际服务地址检查 `/healthz`、`/api/config` 和 Realm 的发现文档。确认
   Kit 返回的 `data.auth.mode` 为 `oidc`，`data.auth.passwordLogin` 为 `true`，
   `data.auth.oidc` 中的 issuer 和客户端与预期一致。以下是默认本地端口的检查命令。

   ```bash
   curl -fsS http://127.0.0.1:8787/healthz
   curl -fsS http://127.0.0.1:8787/api/config
   curl -fsS http://127.0.0.1:8180/realms/kit/.well-known/openid-configuration
   ```

3. 用两个新的 Keycloak 测试账号分别完成绑定和跳过。员工端和 Console 退出后再次点击「企业登录」，
   应在 Keycloak 重新验证。验证后检查 `GET /api/kit/auth/me`，绑定者应得到原 Kit 账号的
   `data.member.member_id`，跳过者应得到首次创建的成员 ID。
   管理员登录 Console 后，可在成员列表查看绑定状态或解除已有绑定。Console 支持企业登录，
   未启用 Console 企业登录的部署使用 `ADMIN_TOKEN`。开发环境可由 `pnpm start` 引导生成管理令牌。

## 排查启动或登录失败

| 表现 | 核对点 |
| --- | --- |
| 首次启动停在下载或 Java 探测 | 核对 GitHub 下载连接、`curl`、`tar` 与 Java 路径。已有发行包可通过 `KIT_KEYCLOAK_HOME` 复用。 |
| 登录页提示回跳地址无效 | 比较浏览器实际地址和 Valid redirect URIs，包括 `localhost` 与 `127.0.0.1` 的差异。本地 React 端口可通过 `KIT_WEB_DEV_PORT` 调整，重启后会补齐本地回跳地址。桌面安装包固定使用 `http://127.0.0.1:47321/`。 |
| `403 oidc_onboarding_required` | 在首次登录弹窗验证已有 Kit 密码，或点击「跳过」创建仅 SSO 成员。 |
| `403 member_not_bound` | 核对管理员解绑或旧库历史解绑。恢复访问时，管理员核实目标 Kit 成员和当前 Realm 的 Keycloak 用户 ID（`sub`），调用 `PUT /api/admin/members/:memberId/oidc-binding` 并提交 `{"sub":"<Keycloak 用户 ID>"}`，随后让员工重新登录。 |
| 企业令牌兑换返回 `401` | 核对 access token 的有效期、`iss`、`aud` 和 `azp`。`aud` 应包含 Kit API 受众，`azp` 应为 Kit Web 客户端。换绑后重新登录。 |
| 网页刷新后回到登录页 | 检查 Kit Cookie 的域名、路径、SameSite、跨域来源与有效期。通过 Kit 的 `auth/me` 恢复会话。 |
| 机密客户端发起 PAR 或换令牌时认证失败 | 检查 Keycloak 的 Client authentication、Client ID and Secret、客户端 ID 及当前 Credentials。轮换后更新 Kit 的服务端密钥并重启。 |
| `401 oidc_id_token_invalid` | 核对 Keycloak 的 Realm、ID Token 签名配置、客户端受众和登录 `nonce`，从体验页重新发起登录。 |
| `502 oidc_admin_authorization_unavailable` | 核对同一客户端的 Service accounts roles、`realm-management:view-users`、可选 scope `kc-admin-api` 以及 Kit Server 到当前 Realm 管理 API 的访问。 |
| 获取公钥失败或返回可重试 `502 provider_error` | 从 Kit Server 运行环境检查 issuer 下的 `/protocol/openid-connect/certs` 是否可访问。 |
