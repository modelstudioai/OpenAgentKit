# 接口与 op 对照表

本文件是「后端有哪些操作」的**唯一真相**。新增/修改后端操作的顺序见
`apps/server/AGENTS.md`；`apps/server/openapi.json` 由路由的 zod schema 生成，前端类型
`packages/sdk/src/protocol/generated/openapi-types.ts`（导出为 `OpenApiPaths`）由 openapi.json
生成，两者都不允许手改。改完路由跑 `pnpm gen:openapi`（已串起两步生成）；
`apps/server/tests/openapi.test.ts` 会校验文档可渲染且仓库内 openapi.json 未漂移。

> **生成链路红线**：路由 schema 不得使用 zod-openapi 渲染不了的类型
> （`z.instanceof(File)` → custom、`z.file()` → file），否则**整份** openapi.json 退化为
> `{ message: "Unknown zod object type…" }`。二进制上传用
> `z.any().openapi({ type: "string", format: "binary" })` 描述，运行时校验写在 handler 内。

状态图例：✅ 已实现并有测试 · 🚧 待补 · 📅 后续

## 通用约定

- 所有响应 `{ data }` 或 `{ error: { code, message, details? } }`；分页统一
  `{ data, next_page_token }`，cursor 是**不透明字符串**，不得转成数字页码。
- Kit 路由声明公开、成员或管理访问权限，由全局 Guard 按实际命中的接口校验身份。
  数据面业务使用 `member` 会话，控制面业务使用 `admin` 会话或机器 Bearer。
  会话凭据缺失或过期返回 401。机器 Bearer 无效或已停用时返回 403。
- Session 消息发送、stream 与审批 GET/POST 要求 `x-kit-protocol-version: 3.0.0`（接受 3.x），
  缺失或混版返回 409。`after` 是 Kit 传输游标，与 Provider `event_id/after_id` 分离。
- 时间戳一律 ISO-8601 UTC。ID 一律透传 Provider 原值，kit 不自造 ID（除 catalog /
  operation / plan 这类 kit 自有对象）。
- **管理端身份与令牌**。Console 以 Cookie 登录，请求附带 `x-kit-session: cookie` 和当前 `x-kit-session-id`，恢复时通过 identity 首读。
  `KIT_MACHINE_TOKENS` 使用独立的机器 ID，审计为 `admin:svc:<sha256>`。非空旧静态令牌配置将阻止启动。
  旧版的 auditor 不生效。旧 Console 兼容分支只在对接没有 login 和 adminAuth 的旧服务时读取旧令牌。切换服务按规范化地址隔离凭据。
- **限流**：按 `subjectId` 的令牌桶（`KIT_RATE_LIMIT_RPS` 默认 20、`KIT_RATE_LIMIT_BURST`
  默认 60，`RPS=0` 关闭）；超限 `429 rate_limited`（`retryable: true`）并带 `retry-after` 秒数。
  公开路由（`/api/config`）无身份，不参与限流。
- **请求体上限**：JSON 走 `KIT_BODY_LIMIT_BYTES`（默认 1 MiB），上传走 `KIT_UPLOAD_MAX_BYTES`
  （默认 20 MiB）；超限 `413` + `invalid_request`。
- **附件扫描闸门**：建会话携带 `files` 或发消息携带 `attachments` 时，服务端有界等待
  provider 扫描完成（`KIT_FILE_SCAN_TIMEOUT_MS`，默认 20s）；未就绪返回 `409 conflict`
  （`retryable: true`），客户端按 `retryable` 退避重试，而不是把 provider 原始报错甩给用户。
- **指标**：`GET /api/admin/metrics` 输出 Prometheus 文本；label 只有路由模板/方法/状态码，
  禁止把 id、令牌、事件正文或用户输入写进 label。
- **跨源**：`KIT_CORS_ORIGINS` 支持 `http://127.0.0.1:*` 形式的 loopback 端口通配，
  用于本地静态服务的动态端口，默认值已含该条；通配写在非 loopback 域名上会被忽略。
  响应暴露 `Content-Disposition` 和 `Retry-After`，允许跨源客户端读取下载文件名和重试时间。

## 公开

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `health` | `GET /healthz` | 存活与 gateway 模式（`sdk` / `mock`） | ✅ |
| `config.get` | `GET /api/config` | 运行时公开配置 `apiBaseUrl`、`protocolVersion`、`auth`、可选的 `adminAuth`、能力开关及 `branding: {productName, logoUrl?}`。品牌由管理端保存，上传 Logo 的 `logoUrl` 指向 `/api/branding/logo?v=<hash>`。**所有端启动必读，禁止假设同源** | ✅ |
| `branding.logo` | `GET /api/branding/logo` | 公开读取管理端上传的 Logo 二进制；响应 Content-Type 为图片类型，CSP sandbox 隔离同源权限并禁止脚本及外部资源（允许 SVG 内联样式），设置 nosniff；hash 查询参数用于缓存破坏，长缓存 immutable；不存在返回 404；不参与身份与限流 | ✅ |
| `auth.register` | `POST /api/kit/auth/register` | 仅 `login.member.registration=true` 时开放。可信网页发送 `X-Kit-Session: cookie`、`{username,password,confirm_password}`，创建本地普通员工，204 无响应体，不签发会话。参数错误 400、关闭或来源不可信 403、重名 409、限流 429。结果未知时先尝试登录，禁止自动重发。 | ✅ |
| `auth.login` | `POST /api/kit/auth/login` | 提交 `{username,password}` 和 `X-Kit-Session: cookie`，服务端设置 HttpOnly Cookie 并返回成员身份、有效期和公开的 `session_id`。仅本地密码成员可登录，错误凭据返回 401，登录限流返回 429。禁止缓存 | ✅ |
| `auth.logout` | `POST /api/kit/auth/logout` | 撤销请求携带的令牌在 Kit 的访问权并关闭对应 SSE，幂等 204。已过期令牌也可退出。Keycloak 会话继续有效 | ✅ |

## 登录提供方注册

原有 `createApp(config)` 仍只装配密码和按原环境启用的单个 Keycloak。扩展由可信宿主在装配时显式传入，默认启动命令不扫描插件目录。示例中 `provider` 是宿主实现的独立实例。

```ts
const app = await createApp(config, [
  { id: "partner", label: "合作方登录", roles: ["member", "admin"], provider },
]);
```

实现 `EnterpriseProvider` 或继承 `OidcProvider`，每个模块使用自己的构造器和唯一 issuer。协议为机密 OIDC 授权码、PKCE S256、fragment、客户端 Basic 换码，授权、换码和 JWKS 端点与 issuer 同源。扩展的用户资料端点可省略。内置验签器要求 RS256、访问令牌的 typ=Bearer、azp、aud、sub、iat、exp、jti，以及 ID Token 的 nonce、sub 和客户端受众。自定义验签器承担相同校验责任。密钥只在服务端提供。扩展不支持 PAR，内置 Keycloak 的 Public、Confidential 和 PAR 保持原行为。管理员须独立登记回调和组，历史双组部署禁止加挂管理扩展。无动态停用或多 Keycloak 配置。

仅注册扩展时，公开配置 `login.member` 和 `login.admin` 可带 `sources`、`legacy` 和 `automatic`。每项包括标识、显示名、issuer、clientId 和客户端类型，管理项另有 redirectUri，扩展另有 authorizationEndpoint。原入口优先作为兼容项，无原入口时使用本端首个注册项。可选 `automatic: ["member"]` 或 `["admin"]` 指定恢复失败后一次自动发起，默认手动。请先更新服务端，再更新 SDK、网页与桌面壳，确认旧客户端继续使用原入口后才注册扩展。旧 Console 仍取员工客户端，只在旧入口共用客户端时兼容。

登录、回调、取消、首次入驻和管理员维护员工绑定的请求用 `X-Kit-Auth-Source` 指定入口，省略沿用兼容项。事务绑定入口、签发方、客户端、回调、来源、state 与临时 Cookie。错误来源不得换码。049 中仍用 password 或 oidc，恢复时按角色和原绑定的 issuer 摘要匹配注册项并校验绑定时间、账号状态及权限版本。退出使用原会话标识与 Cookie，不凭来源头改变身份。不得按邮箱合并。

## 成员认证

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `auth.me` | `GET /api/kit/auth/me` | 使用 Kit 会话恢复当前身份 `{data:{identity,member,expires_at}}`。Cookie 模式另返回公开会话标识。无效、过期或已撤销会话为 401 | ✅ |
| `auth.exchangeOidc` | `POST /api/kit/auth/oidc/exchange` | 公开客户端模式验证 Keycloak access token 并兑换 Kit 会话，通过 Cookie 签发，响应同密码登录。首次未绑定返回 403 | ✅ |
| `auth.startOidc` | `POST /api/kit/auth/oidc/start` | 机密客户端网页提交 `{redirect_uri}`，成功返回 `{data:{authorization_url,state}}` 并设置临时 HttpOnly Cookie。通过 `prompt=login` 要求 Keycloak 重新验证。地址须与该网页来源及服务端登记值匹配。兼容旧服务仅在授权 URL 提供 `state` | ✅ |
| `auth.completeOidc` | `POST /api/kit/auth/oidc/complete` | 同一浏览器提交 `{redirect_uri,state,code}`。直接登录返回 `{data:{status:"authenticated",session}}` 并设置 Kit 会话 Cookie。需要选择时返回 `{data:{status:"onboarding",expires_at,profile}}` | ✅ |
| `auth.cancelOidc` | `POST /api/kit/auth/oidc/cancel` | 同一浏览器提交 `{state}` 放弃该登录或待绑定交易，清理临时 Cookie，返回 204 | ✅ |
| `auth.activity` | `POST /api/kit/auth/activity` | 已登录网页提交前台活动，返回更新后的会话有效期与身份 | ✅ |
| `auth.completeOidcOnboarding` | `POST /api/kit/auth/oidc/onboarding` | 兼容 Keycloak Bearer 客户端。传 `{action:"enter"}` 创建独立无密码成员，或 `{action:"bind",username,password}` 验证原成员。旧版 `{action:"create",username,password,confirm_password}` 仅用于兼容。成功后另行兑换。禁止 skip，绑定冲突 409，验密限流 429 | ✅ |
| `auth.completeConfidentialOidcOnboarding` | `POST /api/kit/auth/oidc/onboarding` | Public 和 Confidential 网页在相同操作体中附加 `state`，凭临时 Cookie 完成交易并签发 Kit Cookie，响应为登录会话视图 | ✅ |
| `auth.updatePassword` | `POST /api/kit/auth/password` | 当前员工 Cookie 加会话标识。首次设密传 `{action:"set",username,password,confirm_password}`，改密传 `{action:"change",current_password,password,confirm_password}`。成功撤销原会话并签发新会话 | ✅ |

- Kit Server 默认同时启用企业登录和 Kit 密码登录。启用时返回 `auth.mode: "oidc"`、`auth.passwordLogin: true`
  和 `auth.oidc: { issuer, clientId }`。体验页启动时校验认证配置。macOS / Linux 的开发入口可自动准备本地 Realm。
  机密客户端额外提供 `auth.oidc.clientType: "confidential"`。该字段省略时，体验页使用公开客户端流程。
  允许自助入驻且员工密码开启时，未绑定员工可以直接进入独立无密码账号或验证关联。`enter` 拒绝附加凭据。密码关闭时自动创建无密码成员，拒绝自助验密和密码写入。
- 已登录的密码员工主动关联时，Public 的 exchange 或 Confidential 的 complete 请求体附带 `link_session_id`，须与原员工 Cookie 匹配。服务端复核准入和双方未绑定，成功后轮换会话并保留成员 ID。占用返回 409，不切换账号。
- `KIT_SSO_ENABLED=false` 时可省略 Realm 配置。服务端返回 `auth: { mode: "member", passwordLogin: true }`，
  省略 `auth.oidc` 和 `adminAuth`。企业登录接口拒绝请求，企业认证签发的员工及管理员会话访问业务接口返回 401。
  原成员账号、绑定、历史会话和用量保留，员工账密登录继续使用相同的 `member_id`。
- 历史 `KIT_AUTH_MODE=member` 按当前开关运行，设置 `anonymous` 时服务拒绝启动。`KIT_OIDC_PASSWORD_LOGIN` 已退役。
- `auth.oidc.adminUsersUrl` 是当前 Keycloak Realm 用户管理页的完整链接。Server 默认按 issuer 生成，
  可用 `KIT_KEYCLOAK_USERS_URL` 覆盖。Console 创建用户页的链接和成员列表的「企业登录详情」
  均原样打开该地址。后端省略 `adminUsersUrl` 时，成员列表仍可展示已配置 Realm 的绑定状态。
- 公开客户端登录兑换和首次绑定接收为员工端客户端和 Kit API 签发的 Keycloak access token。成员业务 API 通过 Kit 会话授权。
  需要选择账号时返回 403，`details.reason = oidc_onboarding_required`。Cookie 模式附加 `profile`、`state`、`expires_at` 和临时 HttpOnly Cookie。资料字段为旧客户端保留，欢迎弹窗不展示个人信息，不预填登录用户名。
  此时员工可完成首次登录或退出。已解绑的企业身份返回 `403 member_not_bound`，只能由管理员重新绑定。
  旧库有待核对的历史解绑时，未绑定身份的企业登录和自助入驻也返回 `403 member_not_bound`。
  首登绑定输错 Kit 密码返回 401 和 `error.message_key = serverErrors.invalidCredentials`，可留在弹窗重试。
  公钥暂时不可用返回可重试的 `502 provider_error`。后续登录按 `(iss, sub)` 恢复成员。
- 机密网页的 start、complete、cancel 和首次绑定请求携带 `X-Kit-Session: cookie` 及可信网页来源。
  启用 `KIT_OIDC_PAR_ENABLED=true` 时，授权 URL 携带 `client_id` 与 `request_uri`，网页从响应字段读取 `state`。
  PAR 失败返回 `502 provider_error`，成功才设置临时 Cookie 并返回跳转地址。
  上游换票和验签在 Kit 内完成。授权码换回的 ID Token 必须符合客户端受众及本次 `nonce`，
  并与已验证的 Access Token 具有同一个用户标识。ID Token 校验失败返回 `401 unauthorized`，
  `details.reason = oidc_id_token_invalid`。
  首次建号资料按已验证 ID Token、同一 `sub` 的 UserInfo、已验证 Access Token 的顺序取值。
  Kit 只在身份尚未绑定且 ID Token 缺少资料时查询 UserInfo。查询不可用或主体不符时，使用令牌中的已验证资料。
  邮箱只采用 Keycloak 标记为已验证的值。
  待绑定状态最迟五分钟失效，若上游凭据更早到期则以其到期时间为准。
  重复的授权码回调或升级前尚未换码的交易须重新发起登录。输入错误 Kit 密码可在原弹窗重试。
- 用户名 trim 后忽略大小写；密码不 trim。登录未知账号与错误密码使用相同错误，错误消息、
  审计和日志不包含输入密码或令牌。登录独立限制全局 / 用户名尝试频率及并发密码派生数量。
- 新会话空闲 12 小时、最长 7 天，数据库仅保存令牌摘要。升级前的账密凭据保留原 8 小时有效期。
- 浏览器登录或兑换携带 `X-Kit-Session: cookie`，由 Kit 设置 HttpOnly Cookie。刷新先用 `GET /api/kit/auth/me` 读取当前成员和 `session_id`。成员请求（含 SSE）携带 Cookie 和 `X-Kit-Session-Id` 防止跨标签页串号；写操作校验来源。Cookie 模式不会在响应体返回访问令牌。
- 网页只在前台交互时限频发送 `auth.activity`。读登录状态、SSE 心跳与后台轮询不会延长网页会话。到期由用户重新发起登录。
- 退出、认证失效或用户切换会清理旧请求、SSE、消息、草稿、附件与用量。退出撤销失败时
  提供重试，业务页保持锁定。
- 本地成员 `identity.subjectId = member.member_id`；已有匿名数据不会自动迁移。
  自建后端身份仍由调用方提供，本地成员接口不会改变自定义 ChatProvider 合同。
- 升级旧数据库时，迁移 `006_legacy_file_ownership` 从已有 Session 的 `files_json` 恢复文件
  归属：仅采纳在所有历史挂载中指向唯一 subject 的文件，保留已有上传记录。原身份可继续
  下载与挂载；跨身份歧义、无挂载记录的旧文件仍拒绝访问，须重新上传。这不合并匿名与成员身份。

## 后台设备接口

### 独立设备与任务

服务端默认关闭设备通道。设置 `KIT_DEVICE_WORKER_DIR` 后在该目录使用独立队列 `device-queue.sqlite`。
未配置、空值或 `off` 时下列设备接口均返回 404。`GET /api/config` 不提供设备能力开关。
`KIT_DEVICE_JOB_TTL_MS` 可设为 30000 至 86400000 毫秒，默认 86400000。启用员工页本地工具不会创建邀请、配对或开启后台执行。

成员使用受信宿主提供的管理入口创建配对码，指定项目别名、允许的执行器、默认执行器和写入范围。
派单时选择已发布的独立执行智能体及其会话，服务端核验该会话的 `run_local_agent` 声明。
普通聊天和原有本地工具不会自动发起设备任务。

前八项使用员工 Cookie、会话头及原有成员权限。配对仅接受一次性码。其余 Worker 请求使用配对签发的独立
`Authorization: Bearer <token>`，不得携带浏览器来源、Cookie 或员工会话头。设备主动请求服务端，服务端不回连设备。
成功响应均为 `{data: ...}`。设备和任务响应禁止缓存。时间戳以毫秒计，`ref` 为 `{jobId,lease}`，`lease` 是该次领取的租约凭据。

| op | 方法与路径 | 请求与返回 | 状态 |
| --- | --- | --- | --- |
| `devices.invite` | `POST /api/kit/devices/invite` | 员工指定 `{name,project,agents,defaultAgent,write}`，返回 `{code,expiresAt}`。执行器为 1–32 个不重复的 ID，匹配 `^[a-z][a-z0-9_-]{0,63}$`，默认项须在授权范围内 | ✅ |
| `devices.list` | `GET /api/kit/devices` | 本人的配对范围及 `deviceId,ready,lastSeen,revoked`，不返回凭据 | ✅ |
| `devices.revoke` | `POST /api/kit/devices/:deviceId/revoke` | 撤销本人设备，返回 `{ok:true}`，原令牌不得继续领单或开工 | ✅ |
| `deviceJobs.submit` | `POST /api/kit/device-jobs` | `{sessionId,text,clientMessageId,previousJobId?,deviceId?}`，正文上限 12000 字符，202 返回 `{round,turnEventId}`。受理不代表派单或完成 | ✅ |
| `deviceJobs.list` | `GET /api/kit/device-jobs` | 可按 `?sessionId=` 过滤，只返回本人任务状态和回执标识，不含任务正文、租约密钥或摘要 | ✅ |
| `deviceJobs.preview` | `GET /api/kit/device-jobs/:jobId/preview` | 仅任务所属成员能核对当前任务 `{agent,project,objective,path?,write}` | ✅ |
| `deviceJobs.approve` | `POST /api/kit/device-jobs/:jobId/approve` | 批准本人当前任务，返回任务状态，不能另传设备或执行内容 | ✅ |
| `deviceJobs.cancel` | `POST /api/kit/device-jobs/:jobId/cancel` | 取消本人任务，返回任务状态。已发生的操作不能靠取消撤销 | ✅ |
| `deviceWorker.pair` | `POST /api/kit/device-worker/pair` | `{code}` 换取 `{deviceId,token,scope}`。配对码限用一次 | ✅ |
| `deviceWorker.heartbeat` | `POST /api/kit/device-worker/heartbeat` | `{ready,ref?,lookup?,match?}`，就绪执行器须为配对范围的子集。携带当前租约时续租并核对 `{cancelled}` | ✅ |
| `deviceWorker.claim` | `POST /api/kit/device-worker/claim` | `{waitMs?,supportsResume?}`，允许 0 至 15000。返回 `{jobId,deviceId,lease,agent,project,objective,path?,write,expiresAt,previousJobId?}` 或 `null` | ✅ |
| `deviceWorker.ack` | `POST /api/kit/device-worker/ack` | 用 `{jobId,lease}` 确认接收，返回 `{ok:true}`。仍需申请启动许可 | ✅ |
| `deviceWorker.reject` | `POST /api/kit/device-worker/reject` | 仅原设备在 ACK 前用当前 `{jobId,lease,reason}` 拒单。原因限 `read_only`、`invalid_target`，不执行作业，按原调用回填失败 | ✅ |
| `deviceWorker.start` | `POST /api/kit/device-worker/start` | 用 `{jobId,lease}` 复核当前任务及授权，取得 `{ok:true}` 后才能开工 | ✅ |
| `deviceWorker.result` | `POST /api/kit/device-worker/result` | `{jobId,lease,status,text}` 交付终态，返回 `{receipt,state,settled}`。按原任务核对迟到或重复回执 | ✅ |

额外安装受信应用后才有以下三个操作。两个成员操作从 Kit 成员会话取身份。设备应用交换使用 Worker 身份及独立应用授权，不能调用成员操作。

| 操作 | HTTP | 输入与约束 | 实现 |
| --- | --- | --- | --- |
| `deviceApplication.invoke` | `POST /api/kit/device-app/invoke` | `{action,input?}`，仅本人绑定的业务应用可处理。未知结果先查原业务记录 | ✅ |
| `deviceApplication.preference` | `POST /api/kit/devices/:deviceId/default` | `{agent}`，限本人当前配对内的执行器，不改变已冻结轮次 | ✅ |
| `deviceApplication.exchange` | `POST /api/kit/device-worker/exchange` | `{input}`，仅对当前配对、有效成员和另行授权的应用开放；通道未配置时返回 404，越权为 403 | ✅ |

`/client` 提供 `invoke(action,input?)` 与 `setDeviceDefault(deviceId,agent)`。
可选路径定位使用心跳 `lookup:true` 领取短期 `{id,path}`，仅原设备以 `match:{id,found}` 报告是否匹配。定位不授权执行。
声明支持续接的 Worker 才会收到由原作业生成的 `previousJobId`，不能从模型参数接受原生会话 ID。

受信 Node 宿主从 [`@openagentkit/device-sdk` 0.5.0](../packages/device-sdk/README.md) 的 `/client` 导入
`createDeviceClient({ baseUrl })`，`login({ username, password })` 后可使用下列成员方法。
客户端在内存中维护当前成员会话，结束后调用 `logout()`。设备令牌和领取作业的接口不进入成员客户端。

| 用途 | 方法 |
| --- | --- |
| 选择执行 Agent、会话和查看答复 | `listAgents()`、`listSessions(slug)`、`createSession(slug)`、`sessionMessages(sessionId)` |
| 管理本人设备 | `inviteDevice(input)`、`listDevices()`、`revokeDevice(deviceId)` |
| 派单和核验 | `submitDeviceJob(input)`、`listDeviceJobs(sessionId?)`、`previewDeviceJob(jobId)`、`approveDeviceJob(jobId)`、`cancelDeviceJob(jobId)` |

### 设备宿主与策略

- `createApp(config, extensions, { deviceRouting })` 接受 `/routing` 的 `DeviceRoutingPolicy`。默认按配对时的
  默认执行器派单，多设备时需指定 `deviceId` 或用同会话已回填的 `previousJobId` 续接。宿主可实现设备别名、
  排除设备和执行器专属词。HTTP 请求不接受 `agent` 或 `channel`。策略不能扩大授权或更换已锁定的目标。
- `@openagentpack/kit-server` 的 `createDeviceHost(app, { owner, workspace })` 返回
  `@openagentkit/device-sdk/channel` 的 `DeviceChannelHost`。身份绑定取自可信服务端，设备服务未开启时拒绝创建。
  应用扩展的 `cancelUnstarted` 在原子事务中复查未开工，`verifyResult` 仅据原作业、设备及已核验回执确认标记，不回传原始工具正文。
  接力宿主另行实现 `connectDeviceChannel(host, binding, adapter, policy, { file })`，负责渠道身份、
  去重、接手、审批、发送、回查及其持久账本。详见[渠道接入](device-workers.md#渠道接入)。
- 设备宿主从 `@openagentkit/device-sdk/worker` 调用 `createDeviceWorker` 并注入只读驱动。
  [Codex 示例](device-workers.md#用-codex-示例验证配对)单独构建，不随 SDK 交付。

`DeviceTurnRef` 为 `{ sessionId, round, turnEventId }`。以下接口只在服务端调用，不公开为 HTTP 操作。

| `DeviceChannelHost` 方法 | 核验与结果 |
| --- | --- |
| `authorize(sessionId)` | 核对绑定成员、会话归属、归档状态和使用权限，返回 `{ owner, workspace }` |
| `submit(input, onRejectedBeforeSend)` | 由宿主提交已核验的渠道任务，返回 `{ round, turnEventId }`。仅在本次请求确定未进入 Provider 时通知释放占位。同轮重复提交不能释放首份发送意图 |
| `recover(input)` | 通过原 `clientMessageId`、成员受理记录及 Provider 历史核验原请求。无法确认时不给出成功回执，不重发 |
| `preview(turn)` | 复核原会话、轮次与回填，返回 `{ text, outcome, jobId? }`，不发送渠道消息 |
| `cancel(turn)` | 仅处理原轮次。取消成立或已无可执行作业时返回 `undefined`，原结果已确认回填时返回 `completed`。回填中未确认时抛 `request_pending`，宿主保留 `cancelling`，不提前报告已取消 |

### 独立宿主的本机 Agent 委派

独立宿主从 `@openagentkit/device-sdk` 根入口导入下表前两个函数。`@openagentkit/sdk/protocol`
提供待办核验和结果编码，无需安装设备包。宿主负责发布独立执行 Agent、发送任务和回填事件。
员工页的普通聊天不自动注册或处理 `run_local_agent`，本机工具接口不接收其结果。

| 调用顺序 | 输入和返回 |
| --- | --- |
| `localAgentFunction()` | 生成 `run_local_agent` 声明，加入独立 Agent 的发布计划。参数为 `{round,target,objective,path?,write?}` |
| `localAgentTargets(allowed, relayDeviceId?)` | 对本轮已授权候选生成 `{target,device,project,agent,online,ready,local?}[]`。输入的 `device` 为内部 ID，输出的 `device` 取 `deviceName`。传入中继设备 ID 时才附带 `local`，标记哪一台是中继本机。无效或重复的 `target` 会抛错 |
| `pendingLocalAgentRequest(turn, events, pendingCallIds)` | 输入冻结的 `{round,turnEventId,targets:[{target,writable}]}`、同一会话按时间升序的完整事件及当前待办 ID。返回 `{requestEventId,callId,threadId?,task}`，无法核实时返回 `undefined`，不得派单 |
| `localAgentToolResult(request, {status,text})` | 把已核实的终态编码为原调用的 `function_call_output`。仅 `done` 为成功，`failed`、`cancelled`、`unknown` 均带 `is_error: true`。此函数不发送事件 |

宿主先为每个设备、项目和执行器组合分配不包含私有信息的唯一 `target`，再将投影后的候选、`round` 和任务交给 MA。
`turnEventId` 取自本轮用户消息受理回执，`writable` 由宿主按当前授权冻结。派单前仍须遵循[委派核验协议](protocol.md#独立宿主的设备委派)。

## 数据面 `/api/kit/*`（终端用户）

强制鉴权时，员工按登录身份的 `member_id` 访问当前目录条目和本人会话。个人与所有所属组授权
取最高档，`use` 包含 `read`。无授权的条目与已绑定会话在搜索、计数、排行和分页之前过滤，
直达访问返回 404。有读取资格的员工执行新建、发送、挂载、审批决定或中断时需要 `use`，
仅可读时返回 403。服务端在 Provider 写入前复核权限。目录、会话和产物响应使用 `private, no-store`。

目录条目、广场和会话视图返回当前有效 `permission`。已下架条目保留有权员工的原会话入口，
仍有 `use` 时可按原会话 ID 继续发送。新会话需从已上架条目创建。
已软删条目有 `read` 时可回看。仍为空绑定的旧会话保留本人回看、子线程及已交付产物下载。
两类历史使用 `history_only: true`，按独立接口分页读取。
非空 `catalog_entry_id` 丢失目录记录时按数据异常返回 404。本人改名、归档和删除需要读取资格，
归档与删除仍使用一次性确认令牌。

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `agents.list` | `GET /api/kit/agents` | 已上架 Catalog Entry 列表（slug/展示名/图标/描述/开场白/示例问题/主题/能力） | ✅ |
| `agents.get` | `GET /api/kit/agents/:slug` | 单个已上架条目；未上架 404；懒读取远端 Agent 资源投影 `resources`（tools/skills/mcp_servers，仅成员侧展示），Provider 失败时省略该字段；目录记忆配置投影 `memory_stores`（仅名称/描述，无库 ID、权限或条目），未配置或读取失败时省略 | ✅ |
| `sessions.agents.list` | `GET /api/kit/session-agents` | 当前 subjectId 的未归档体验会话中，与未软删目录条目 ID 关联的 slug，返回 `{data:string[]}`；包含已下架的条目，按各组最近活动倒序，全量读取本地索引 | ✅ |
| `sessions.list` | `GET /api/kit/sessions` | 当前 subjectId 的体验会话摘要，`?agent_slug=&active_entry_only=true&limit=&page_token=&include_archived=&q=`；按 `COALESCE(last_event_at,created_at)`、`session_id` 双字段倒序分页，返回 `{data,next_page_token}`。`limit` 为 1..200（缺省 50），`include_archived=false` 在分页前排除归档，缺省仍包含归档。`active_entry_only=true` 须同时提供 `agent_slug`，分组只读取该 slug 当前未软删条目 ID 绑定的会话。`q` 为 1..100 字符关键词，在分页前按标题、智能体 slug 及会话关联的当前 Catalog 展示名过滤。游标绑定身份、智能体筛选、归档条件、关键词及分组条目 ID，条件不匹配或游标无效返回 400；最后一页返回 null。仅查询运营索引，不读取事件正文。`last_event_at` 由发消息推进，订阅水合与归档仅同步状态，点开回看不改排序；运行态由完整事件账本和受理中的 pending turn 共同投影，重复的旧 idle 不得结束新回合。共享泵在订阅者离开后继续跟踪 running 回合到终态；仅对没有上游泵的存量 running 行在 2 分钟后兜底对账，详情 idle 仍需历史投影确认非 running，同一会话 60 秒内不重复探测，失败保留原值，最终一致 | ✅ |
| `sessions.create` | `POST /api/kit/sessions` | `{ agent_slug, title?, files? }` → 建 Provider Session 并落本地索引；`files` 为已上传附件，服务层在建会话后经运行时挂载进 sandbox（创建载荷不带文件——创建时 file_resource 回显成功但沙箱不物化，实测 2026-11-03；mount_path 省略时按 `/mnt/session/uploads/<文件名>` 解析，重名自动 `-2`；挂载失败回滚已挂载并删除刚建会话），详情回显 `files`；已有会话追加挂载走 `sessions.messages.send` 的 `attachments`。provider wire 形状与沙箱物化矩阵见 `docs/research/bailian-session-file-mount.md` | ✅ |
| `sessions.get` | `GET /api/kit/sessions/:sessionId` | 会话详情 + 归属校验（非本人 404，不泄露存在性）；含本会话手动设置的 `text_steer_enabled`（缺失按关闭处理，实时协作不改变该值）及挂载的 `files`（本地索引为权威，运行时挂载 provider 不回显），Provider 返回时含累计 `usage` 与秒单位 `stats`，缺失不补零 | ✅ |
| `sessions.artifacts.list` | `GET /api/kit/sessions/:sessionId/artifacts` | Provider Files API 按 `scope_id=sessionId` 返回 Agent 生成物（PDF/TTF/TXT 等），归属校验（非本人 404）；返回 `{data:[{file_id,filename,content_type?,size?}]}`，不读事件正文。SSE 事件中的 `artifact` 仍由 Chat 投影展示，两者按 `file_id` 合并 | ✅ |
| `sessions.update` | `PATCH /api/kit/sessions/:sessionId` | 传 `{title}` 改标题，或由可用会话的本人传 `{text_steer_enabled:boolean}` 更新本会话的引导偏好，二者互斥。偏好只更新 Kit 索引，响应含更新后的布尔值 | ✅ |
| `sessions.plan` | `POST /api/kit/sessions/:sessionId/plan` | `{ action: archive\|delete }` → `{ plan_id, confirm_token, destructive, expires_at, diff }`；会话级破坏性动作的第一段 | ✅ |
| `sessions.archive` | `POST /api/kit/sessions/:sessionId/archive` | `{ plan_id, confirm_token }` → `{data:{archived:true}}`。Provider 归档成功时更新本地状态；归档请求和随后查询的会话详情均返回 404 时清理本地索引、保留成员用量记录并返回成功。空令牌 400，目标不匹配及伪造/重放令牌 428 | ✅ |
| `sessions.delete` | `DELETE /api/kit/sessions/:sessionId` | `{ plan_id, confirm_token }` → 确认后删除 Provider 会话及本地索引。Provider 会话详情明确返回 404 时清理本地索引并保留成员用量记录。远端仍存在的本地成员会话须先核对等待队列，确认执行结束并保存用量快照。补同步后再次核对队列、运行状态和用量，等待项未清空或快照失效时返回可重试的 409，须重新确认删除。启用回写时，首次远端删除前须完成正文补同步，失败或超时返回可重试的 409。结果不明的删除在重新确认后先查详情，明确不存在时只补本地清理。已删除会话及其已知用量继续计入成员统计 | ✅ |
| `sessions.messages.send` | `POST /api/kit/sessions/:sessionId/messages` | `{ text, skills?, client_message_id?, attachments?, write_target?, delivery?, expected_turn_id?, expected_turn_boundary?, expected_turn_input_id? }` → 发送并触发流式。引导可带 `expected_turn_id` 和 `expected_turn_boundary`。前者是主轮起始事件 ID，后者是前一个主轮终态 ID（首轮为 null），只给后者返回 400。`expected_turn_input_id` 是本轮主输入的回显事件 ID，需同时提供上述两个字段。发起写入前已换轮或目标不明返回 409。已受理后发现轮次无法核实时仍返回 202 和原 `event_ids`，另带 `turn_unconfirmed: true`，请先核对会话，不要重发。`delivery=steer` 需当前会话已启用文本引导或正在使用实时协作，否则返回 403。归档后拒绝两种投递。启用用量限制且当前轮执行中不能排队时返回 409，`details.reason=inbox_turn_running`。会话仅可读时返回 403，有效权限及历史兼容见本节约定。`skills` 为技能 token 授权名单（ADR-0016，从正文输入标记派生）：发送服务层在 mock/live 共用路径上把名单内技能名的 `/name` 输入标记转为协议 token `[使用 Skill:name]`（未授权名原样保留，无 skills 不改写），详见 `docs/protocol.md` 技能 token 节。`attachments` 非空时先经 SDK 公开 API 运行时挂载进 sandbox 再发送（发送失败自动卸载回滚；未就绪 409 `conflict` 可重试；非本人上传 404），详见 `docs/protocol.md`。订阅就绪及工具审批校验后，本地成员检查月度与日度 Token/执行时长，超限 403 `quota_exceeded`（月度 details 含 metric/month/limit/used/remaining/reset_at，日度含 period:"day"/day/reset_at，其余同），指标不可确认或上一轮未结束返回 409。随后记录 1 Turn；前置拒绝不写账本，成功受理的 `client_message_id` 重放不重复发送或计量 | ✅ |
| `sessions.skydive` | `POST /api/kit/sessions/:sessionId/skydive` | 服务端开通时允许本人可用会话请求视觉推理 infer、建立语音连接 open、交换音频、已共享画面与受限模型事件 exchange、关闭 close。桌面选中画面后用 `share_open` 登记共享并取得临时 `channel`，`share_open` 可传 `defer_activation=true`，在首次 `share_renew` 前不启用临时引导。`open` 可传 `screen_only=true`，此连接不接受音频且不提供语音引导授权。语音 `open` 可传 `defer_activation=true`，首次成功 `exchange` 后才启用临时引导。`share_renew` 确认并续期，`share_close` 注销（后两者传 `channel`，成功返回 `{}`，续期失效返回 409）。仅返回本人的临时通道标识与白名单字段。exchange 的可选 `context_id` 关联原语音输入与工具事件。响应持续无法对齐时返回 409，`details.reason=voice_reconnect_required`，需重新开启语音 | ✅ |
| `sessions.inbox` | `GET /api/kit/sessions/:sessionId/inbox` | 本人可用会话的等待消息，按 seq 返回事件 ID、版本、可编辑性和文本摘要 | ✅ |
| `sessions.inbox.update` | `POST /api/kit/sessions/:sessionId/inbox` | action 为 edit、steer 或 withdraw，传 event_id。编辑还需 expected_version 和 text。保留原附件，版本冲突回读。`action=steer` 可带 `expected_turn_id`、`expected_turn_boundary` 和 `expected_turn_input_id`，与直接发送引导执行相同的会话和轮次校验。成功返回 `accepted: true`，受理后轮次无法核实时另带 `turn_unconfirmed: true`，不能据此重新投递 | ✅ |
| `sessions.interrupt` | `POST /api/kit/sessions/:sessionId/interrupt` | 中断当前 Turn | ✅ |
| `sessions.events.list` | `GET /api/kit/sessions/:sessionId/events` | 完整快照历史分页，`?after_id=&limit=&page_token=`。已配置 MongoDB 时，第一页核对云上末条、跨库发布版本及副本事件顺序，未对齐则同请求内补同步。`kitm1.` 游标绑定副本版本，后续页只读本地。版本失效返回可重试的 `provider_error`，客户端从首页重读。`KIT_MONGODB_URL=off` 时不回写，直接读 Provider 事件分页，游标原样透传 | ✅ |
| `sessions.threads.list` | `GET /api/kit/sessions/:sessionId/threads` | 子 Agent 线程摘要分页，`?limit=&page_token=`；校验本人 experience Session，SDK 查询并按绑定版本补充 Agent 名称 | ✅ |
| `sessions.threads.events` | `GET /api/kit/sessions/:sessionId/threads/:threadId/events` | 子 Agent 完整快照事件分页，最新在前；`?limit=&page_token=`；仅接受 `sthr_*`，与 Session 一起交给 Provider 校验 | ✅ |
| `sessions.stream` | `GET /api/kit/sessions/:sessionId/stream` | 协议 3.0 实时 SSE，`?after=` 续传实时变更，失效后通过 `sessions.events.list` 加载历史。`KIT_SESSION_MESSAGE_SYNC_MODE=stream`（缺省）时，主会话实时 idle/failed 后封存代号并入队写 MongoDB | ✅ |
| `webhooks.bailian` | `POST /api/kit/webhooks/bailian` | 公开回调。须配置签名密钥并开启消息 Webhook 或后台设备服务，否则 404。验签后终态按已启用的用途分别入队，返回 200。设备通知只唤醒原轮核对 | ✅ |
| `sessions.tool-approvals.list` | `GET /api/kit/sessions/:sessionId/tool-approvals` | 当前 requires_action、批次、待办调用、请求详情及可选写入限制；归属检查，历史请求不自动激活 | ✅ |
| `sessions.local-tools.list` | `GET /api/kit/sessions/:sessionId/local-tools` | 只读核验入口及待办，返回 `{data:{mode,pending,turn_event_id?,turn_unconfirmed?,catalogs?,write_protection?,write_target?,write_blocked?}}`。核验通过时为 `preset`，否则为 `unsupported` 且本机待办为空 | ✅ |
| `sessions.local-tools.outputs` | `POST /api/kit/sessions/:sessionId/local-tools/outputs` | `{request_event_id,call_id,session_thread_id?,output,is_error}`。按待办的原线程回填，受理返回 202 和 `{data:{event_ids}}`。请求变化、结果未知或重复返回 409，成功回填与直调声明或受核验的写入限制冲突时返回 403 | ✅ |
| `sessions.clarifications.list` | `GET /api/kit/sessions/:sessionId/clarifications` | 当前等待本人回答的 `kit_ask_user` 调用，返回 `{data:{pending:[{request_event_id,call_id,session_thread_id?,questions}]}}`。声明缺失或没有待办时返回空列表，问题格式无效时 `questions=null` | ✅ |
| `sessions.clarifications.respond` | `POST /api/kit/sessions/:sessionId/clarifications/responses` | `{request_event_id,call_id,status,answers,note?}`；`status` 为 `submitted` 或 `skipped`，答案包含 `questionId` 和适用的 `text`、`optionIds` 或 `other`。整组跳过发送空答案且省略补充。服务端核对当前待办并按原调用、原线程回填，返回 202 和 `{data:{event_ids}}`。无效答案 400，调用过期、重复或结果未知 409 | ✅ |
| `sessions.tool-approvals.respond` | `POST /api/kit/sessions/:sessionId/tool-approvals` | `{ batch_id, call_id, request_event_id?, result: allow/deny, deny_message? }`；单项决策，原因最多 200 字符；会话仅可读或尝试批准被写入限制阻止的请求时返回 403，过期或重复返回 409。本地成员 allow 还检查该轮开始月的限额，deny 不受额度阻止；执行结果由 Provider 事件确认 | ✅ |
| `files.upload` | `POST /api/kit/files` | multipart（字段名 `file`）上传附件 → `{ file_id, filename, size }`；记录当前 subjectId，只有本人可挂载；黑名单扩展名（`.mjs`，实测 provider 415 拒绝）返回 400 `invalid_request`；超过 `KIT_UPLOAD_MAX_BYTES`（默认 20 MiB）返回 413 | ✅ |
| `files.status` | `GET /api/kit/files/:fileId` | 本人上传附件的安全扫描状态 → `{ file_id, status, available }`（`checking → available`，实测 15~20s）；越权 / 非本人上传 404。客户端在上传后轮询到 `available` 再发送，服务端发送前的扫描闸门保留为兜底 | ✅ |
| `files.download` | `GET /api/kit/files/:fileId/download` | 鉴权代理下载：本人上传文件可直接下载；Artifact 须带 `?session_id=`，验证本人 Session 的 Provider 事件历史确有该文件，或它出现在该会话的 Files 产物清单（`scope_id=sessionId`）中；越权 / 无归属证据 404，屏蔽预签名 URL。Provider 下载返回 401 时映射为 502 `provider_error` | ✅ |
| `plaza.get` | `GET /api/kit/plaza` | 广场视图：已上架条目 + 每条目 `stats{mine,turns_30d,last_used_at}` + 顶层 `featured[]`/`popular[]`/`categories[]`；`?category=&q=` 过滤；popular 无用量数据时回退 ordering | ✅ |
| `quota.get` | `GET /api/kit/quota` | 旧身份的兼容月度 Credits 口径；当前成员返回 Turn 运营计数，Credits 限额为不限量，应使用 `usageLimits.get` 查询有效限额；`?days=`（1..400，缺省 30）指定 `daily` 逐日 Turns 窗口（年维度热力一次查询近 53 周） | ✅ |
| `usageLimits.get` | `GET /api/kit/usage-limits` | 当前本地成员 `{data: MemberUsageLimitView}`（含 `daily` 逐日增量供每日用量热力及 `day_state` 今日限额状态；`?days=`（1..400，缺省 30）指定 daily 窗口长度，含今天 UTC 零值补全）；受保护接口要求有效成员身份，失败不得解释为非成员；禁止缓存 | ✅ |
| `quota.requests.create` | `POST /api/kit/quota/requests` | 提交提额申请 `{requested_credits, reason?}`；已有 pending 时 409 `request_pending` | ✅ |
| `quota.requests.list` | `GET /api/kit/quota/requests` | 我的申请历史 | ✅ |

### 本机工具待办与回填

本机工具待办的 `turn_event_id` 是当前轮主会话用户消息的事件 ID。实际投递的 Inbox 消息归属不明时返回 `turn_unconfirmed: true` 和空待办，暂停执行，提示用户核对后停止本轮再发起。`catalogs` 是清单来源数组，
每项 `{request_event_id,catalog_request_event_id,catalog_call_id,session_thread_id?}` 将 `kit_local_call` 的请求事件
关联到该请求出现前同线程已成功回填的清单请求。无待办时省略两个字段，无可关联清单时省略 `catalogs`。
SDK 按[本机 Function 调用协议](protocol.md#本机-function-调用)核对轮次、绑定和清单，证据不足时不执行。
本机 `bindingId` 不进入员工 API 请求或响应。

待办保留原始 `{request_event_id,call_id,session_thread_id?,name,arguments}`。读取文件时直接返回
`name: "kit_local_read"` 和 `arguments: {path:"note.md"}`。仅已授权扩展需要 `catalogs` 清单来源。
所有请求均须通过[绑定、轮次与审批核验](protocol.md#固定工具直调)。回填不接收新工具名或参数。

### 写入位置

员工发送消息时可传 `write_target: {location,path?,source?}`。省略整个字段走普通模式。SDK Chat 对应选项为 `writeTarget`，
本机控制器的 `beforeSend` 接收同一选择。仅对本次发送有效，具体条件见[本轮写入保护](protocol.md#本轮写入保护)。

手动选择省略 `source`。启用本机工具后，体验页可用 SDK 的 `inferWriteTarget(text)` 判断普通输入。
自动结果带 `source: "inferred"`，不能作为免确认授权。服务端按原文复核，结果不同、未命中或自动结果为
`confirm` 时拒绝发送并返回 `400 invalid_request`。用户可补充原文或手选目标。服务端不会对未传
`write_target` 的旧请求擅自加限制。已绑定宿主需在 `bind` 回执提供 `inferredWriteProtection: true`。

| `location` | 约束 |
| --- | --- |
| `local` | 仅本机，可选授权工作区内的相对文件路径 |
| `cloud` | 仅云端，可选 `/mnt/session/outputs/` 或 `/mnt/session/workspace/` 下的绝对文件路径 |
| `none` | 只读，不带路径 |
| `confirm` | 待确认，不带路径 |

`@openagentkit/sdk/protocol` 的 `matchesWriteTarget(target, location, path)` 只判断请求的端和文件路径是否符合本轮范围。
`matchFileWrite(target, channel, request)` 按实际通道核对 MA 提议的工具、操作及路径，返回匹配的 `{ location, operation, path }`，不匹配时返回 `undefined`。
手选 `confirm` 可将任一端的合法路径交给用户确认，自动推断的 `confirm` 须先澄清。匹配成功仍须核验绑定、路径锁及审批。

路径长度 1 至 512 个字符，用 `/` 分隔。拒绝空段、`.`、`..`、段首尾空白、反斜杠、冒号和控制字符。
目标无效、会话不支持或加入限制后消息超过 32000 字符时拒绝发送，服务端返回 `400 invalid_request`。

- `sessions.local-tools.list` 可在无待办时返回 `write_protection`。值为 `approval` 时云写须审批，`read_only` 时不支持 `cloud`。仅 `preset` 且有已核实的保护能力才可启用。受保护轮的本机待办带 `write_target`，`write_blocked=true` 时禁止本机写入。待办存在但保护能力无法核实时返回 409。
- `sessions.tool-approvals.list` 在受保护轮返回 `write_target`，非读取请求还带 `write_target` 和 `write_blocked`。受阻请求禁止 `allow`，原 `deny` 和停止接口保留。允许决定提交前，目标或审批内容变化返回 409。

### Function 回填诊断

`sessions.local-tools.outputs` 和 `sessions.clarifications.respond` 共用[按会话串行的回填规则](protocol.md#function-回填协调)。
请求和 202 响应格式不变。失败时沿用 `error.details`，按可用性提供下列诊断字段。

| 字段 | 含义 |
| --- | --- |
| `phase`、`reason`、`submission_state` | 失败阶段、原因与提交状态，用于区分发送前冲突、明确拒绝和送达未知 |
| `recheck_count` | 发送前因快照不稳定额外重读的次数 |
| `pending_count_before`、`pending_count_after` | 核验前后的待办数量 |
| `buffer_sequence_before`、`buffer_sequence_after` | 核验前后的 SSE 缓存序号 |
| `provider_status` | 已知的 Provider HTTP 状态码，不能用 Kit 的响应状态代填 |

诊断不含消息、问题和答案正文、工具参数或输出、Provider 原始响应及凭据。缺失字段不能作为安全重发的依据。

## 控制面 `/api/admin/*`（管理端）

### 已退役的目录接口

/api/admin/projects/** 及按项目声明创建调试 Session 的接口已移除（ADR-0018），认证后的访问返回 404。
SDK/CLI 自身的目录能力不受影响；Kit 只提供下面的 YAML 批次接口。

### 一次性资源批次

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `resourceDrafts.active` | `GET /api/admin/resource-drafts/active` | 返回本人可编辑、执行中或成功后待清理的活跃批次 `{data:ResourceDraftView\|null}`。待核对的终态批次按原 ID 读取 | ✅ |
| `resourceDrafts.create` | `POST /api/admin/resource-drafts` | 幂等获取或创建本人唯一活跃批次，返回 `{data:ResourceDraftView}`（200）。新批次初始化独立的空 YAML 声明和空 SDK state。历史批次按原 ID 查询。仅管理员可写 | ✅ |
| `resourceDrafts.get` | `GET /api/admin/resource-drafts/:draftId` | 获取本人批次、已持久化资源绑定与服务端决定的 recovery_action（replan/read_result/finalize/none）；已发布且清理完成后仍可读回执，非本人返回 404；不返回本地路径、源码、SDK state 或凭据 | ✅ |
| `resourceDrafts.finalize` | `POST /api/admin/resource-drafts/:draftId/finalize` | 仅根据已持久化且批次 revision 匹配的 SDK 成功证明补全回执或重试本地清理；不再次执行 Provider 发布。缺成功凭证或结果未知为 409，不能仅凭 state 中已有 ID 标记成功 | ✅ |
| `resourceDrafts.discard` | `POST /api/admin/resource-drafts/:draftId/discard` | 退出向导丢弃本人尚未开始远端发布的批次，返回 `{data:{discarded:boolean}}`。等待在途本地调用结束、作废计划并释放暂存，安全清理本批数据库声明与独立上传暂存后删除草稿记录；不调用 Provider 删除。缺失/已删除或 published 返回 false；非本人 404；发布执行中或结果不明为 409 且 `error.details.reason=publication_unresolved`。本地清理失败返回错误并保留可重试记录；重复旧 ID 请求不影响新批次 | ✅ |


以下资源接口以 `:name` 表示已登记批次 ID，均先核验管理员归属；配置输入复用现有 DTO，
输出去除源码路径字段。新前端使用 `AdminClient.draftResources`，没有 Build 或源码版本操作。

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `resourceDrafts.resources.overview` | `GET /api/admin/resource-drafts/:name/resources` | 修订号与待发布资源摘要，不返回服务器路径 | ✅ |
| `resourceDrafts.resources.declarations.list` | `GET /api/admin/resource-drafts/:name/resources/declarations` | 声明清单；ResourceDraftDeclaration 不含 source_path/owner_agent | ✅ |
| `resourceDrafts.resources.declarations.get` | `GET /api/admin/resource-drafts/:name/resources/declarations/:type/:id` | 单个安全声明；Vault 值不回显 | ✅ |
| `resourceDrafts.resources.declarations.preview` | `POST /api/admin/resource-drafts/:name/resources/declarations/:type/:id/preview` | 沿用 DeclarationPreviewInput，SDK 校验修改或删除 | ✅ |
| `resourceDrafts.resources.declarations.put` | `PUT /api/admin/resource-drafts/:name/resources/declarations/:type/:id` | 沿用 DeclarationWrite；base_revision 乐观锁，成功递增当前修订号；递归拒绝明文凭据，拒绝不改变声明、revision 或已有计划 | ✅ |
| `resourceDrafts.resources.declarations.delete` | `DELETE /api/admin/resource-drafts/:name/resources/declarations/:type/:id` | 沿用 DeclarationDelete；拒绝有损引用配置 | ✅ |
| `resourceDrafts.resources.agents.options` | `GET /api/admin/resource-drafts/:name/resources/agent-options` | 本批共享 Skill 和可复用官方 MCP | ✅ |
| `resourceDrafts.resources.agents.create` | `POST /api/admin/resource-drafts/:name/resources/agents` | 沿用 ProjectAgentCreateInput，返回 ResourceDraftAgentCreateResult；只写 YAML | ✅ |
| `resourceDrafts.resources.environments.create` | `POST /api/admin/resource-drafts/:name/resources/environments` | 沿用 ProjectEnvironmentCreateInput，返回 ResourceDraftEnvironmentCreateResult | ✅ |
| `resourceDrafts.resources.vaults.create` | `POST /api/admin/resource-drafts/:name/resources/vaults` | 沿用 ProjectVaultCreateInput，返回 ResourceDraftVaultCreateResult；值仅保留批次内存 | ✅ |
| `resourceDrafts.resources.memoryStores.create` | `POST /api/admin/resource-drafts/:name/resources/memory-stores` | 沿用 ProjectMemoryStoreCreateInput，返回 ResourceDraftMemoryStoreCreateResult | ✅ |
| `resourceDrafts.resources.memoryStores.get` | `GET /api/admin/resource-drafts/:name/resources/memory-stores/:storeId` | 本批记忆初始化配置，正文按字面量解析 | ✅ |
| `resourceDrafts.resources.bindings.list` | `GET /api/admin/resource-drafts/:name/resources/resource-bindings` | 从 SDK state 投影当前绑定，关闭后读取最小回执 | ✅ |
| `resourceDrafts.resources.bindings.resolve` | `POST /api/admin/resource-drafts/:name/resources/resource-bindings/resolve` | 按显式声明键解析绑定；先验证全部声明存在（缺失 404），仅检查所选项是否已发布且绑定完整（否则 409），不被未选资源阻塞；不从历史回执生成 state | ✅ |
| `resourceDrafts.resources.files.stage` | `POST /api/admin/resource-drafts/:name/resources/file-uploads` | multipart 暂存；沿用上传大小、归属和 TTL 限制 | ✅ |
| `resourceDrafts.resources.files.discard` | `DELETE /api/admin/resource-drafts/:name/resources/file-uploads/:uploadId` | 释放本批未提交上传 | ✅ |
| `resourceDrafts.resources.files.preview` | `POST /api/admin/resource-drafts/:name/resources/file-uploads/preview` | 预览新增文件声明 | ✅ |
| `resourceDrafts.resources.files.commit` | `POST /api/admin/resource-drafts/:name/resources/file-uploads/commit` | 受控暂存文件与声明一起提交；revision 变化使旧 Plan 失效 | ✅ |
| `resourceDrafts.resources.skills.stage` | `POST /api/admin/resource-drafts/:name/resources/skill-uploads` | 校验 ZIP/SKILL.md，保留 SDK 来源检查 | ✅ |
| `resourceDrafts.resources.skills.discard` | `DELETE /api/admin/resource-drafts/:name/resources/skill-uploads/:uploadId` | 释放本批未提交 Skill | ✅ |
| `resourceDrafts.resources.skills.preview` | `POST /api/admin/resource-drafts/:name/resources/skill-uploads/preview` | 预览新增 Skill 声明 | ✅ |
| `resourceDrafts.resources.skills.commit` | `POST /api/admin/resource-drafts/:name/resources/skill-uploads/commit` | 提交 Skill 暂存及 YAML 引用；未绑定 Agent 时阻断发布 | ✅ |
| `resourceDrafts.resources.validate` | `POST /api/admin/resource-drafts/:name/resources/validate` | SDK 离线校验与引用检查，不调用远端写操作 | ✅ |
| `resourceDrafts.resources.plan` | `POST /api/admin/resource-drafts/:name/resources/plan` | 只接受 publish；差异来自 SDK，绑定 revision/YAML/上传清单和 SDK 计划；声明与 state 都为空时返回 SDK 只读空计划，前端直接进入预览；声明为空但 state 非空则 409，不规划删除 | ✅ |
| `resourceDrafts.resources.publish` | `POST /api/admin/resource-drafts/:name/resources/publish` | 必须带 plan_id/confirm_token，返回 Operation。执行前重新核对已确认计划，新建 Agent 时自动注册两个本地 Function | ✅ |

`ResourceDraftView` 包含 `draft_id/project_name/status/resources/cleanup_pending/operation_id?/created_at/updated_at`；
`project_name` 等于 `draft_id`，`status` 为 `draft/publishing/published/failed`。`resources` 沿用五类运行时
`ProjectResourceBinding`，仅投影本地声明键、远端 ID 与实际版本；Agent 必须有具体正整数版本。
内部成功回执另保存已发布 Skill 的 ID 及可证明的版本，SDK 未给版本时不推测。

向导在 `active/create/discard` 上通过 `x-kit-draft-key` 请求头发送浏览器持有的随机 UUID 清理凭证。
服务端创建时只存 SHA-256 哈希；创建重试与 discard 必须匹配，带此头的 active 读取也先校验。
缺失或不匹配返回 `409` 且 `error.details.reason=draft_owned_elsewhere`，不能接管或删除原批次；
已不存在的 discard 仍幂等返回 false。凭证不进入 URL、回执和审计正文，CORS 允许该请求头。
同源页面继续用 Web Lock 互斥，不同浏览器/来源通过服务端凭证隔离。无此头的 active/get 保留管理员读取能力；
存量未登记凭证的 YAML 批次仅允许无此头的 API 显式 create/discard，新向导不能自动清理这些批次。

新批次通过 YAML gateway 调用 SDK 公开对象解析、资源 scope、Plan 与执行入口，不创建 SDK 目录项目。
SDK 执行创建 Agent 请求时，Kit 在原有工具列表后追加七项基础工具、 `kit_local_catalog`、`kit_local_call` 和 `kit_ask_user`，
保留 Agent 指令与其他配置。发布接口无需额外参数，不对已有 Agent、历史版本或会话补录。
新建 Agent 时，追加的整组声明计入计划指纹。执行成功后按回执指定的版本核验入口，无法确认时保留创建回执，
报告 `outcome: "unknown"` 和 `publication.local_functions_unverified`，禁止自动重发创建请求。
注册入口不授予本机权限，实际授权限于用户当前会话连接。
Kit 只保留当前声明，修订号不等于模版历史或 Agent 版本。SDK state 检查点、YAML 和成功证明保存在
Kit 数据库，SDK 管理 state 语义；独立上传暂存受路径边界、哈希和批次互斥保护。Provider 凭据显式传入，
Vault 值只留在批次内存，声明仅保存随机引用；不写全局环境变量。

编辑与编辑预览在 SDK 规范化前递归检查字段和正文，敏感字段仅允许空值或环境变量引用，
不接受明文认证值；Vault 的受保护引用及 HTTP 注入开关保留原语义。读取历史声明时对敏感字段
及凭据式文本脱敏并记录 read_only_paths，不改写原存储；Agent 描述与指令的读取仍保留原文。
安全校验拒绝不回显输入、不递增 revision，也不作废此前有效计划。

Plan/确认令牌绑定批次、主体、当前修订号与声明及上传内容。执行前核对 SDK 计划后才写远端，
只管理本批新内容；导入未修改的远端资源继续按引用使用。SDK 完整成功后先保存独立成功证明，
再验证六类绑定、保存最小回执并清理配置、state 和上传；Agent 必须有具体正整数版本。
部分成功或结果不明保留现场并禁止重发。待核对的终态批次释放当前管理员的活跃位置。
管理端确认本次发布失败后提示失败并重置表单，下一次发布独立生成计划和确认令牌。
明确未写远端的失败批次可通过接口重新 Plan 或丢弃，当前发布页会丢弃该草稿后重置表单。重启只恢复持久状态。
回执持久化后清理失败使用 published/cleanup_pending=true，只重试收尾，不重新发布或重建声明。

旧目录批次由迁移原样归档至 kit_retired_directory_drafts，原目录保留；旧批次不再通过运行接口读取或执行。
迁移释放活动名额，不改现有 YAML 批次。成功回执不得回填后续批次的 SDK state。

### 全局配置

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `admin.branding.get` | `GET /api/admin/branding` | 返回员工端品牌 `{productName, logoUrl?, updatedAt, updatedBy?}`；管理员 可读 | ✅ |
| `admin.branding.update` | `PUT /api/admin/branding` | 保存 `{productName, logoUrl?}`；名称 trim 后 1–60 字。`logoUrl` 为字符串时切换到本站路径/http(s) URL 并清除上传文件；为 `null` 时清除 Logo；省略时保持现有 Logo。保存后写入审计并立即反映到 `GET /api/config` | ✅ |
| `admin.branding.logo` | `POST /api/admin/branding/logo` | multipart `file`；仅接受 PNG/JPEG/WebP/SVG，最大 512KB；存储二进制并清除外部 URL，返回 `BrandingView`，`logoUrl` 指向 `/api/branding/logo?v=<hash>`；成功后写入审计 | ✅ |
| `admin.webhook.get` | `GET /api/admin/webhook` | 返回环境变量 `KIT_WEBHOOK_PUBLIC_URL` 生效后的入口 `{publicUrl?, callbackUrl?, status, probeStatus?, detail?, checkedAt?}`。未配置或尚未登记时 `status` 为 `unconfigured`。不返回签名密钥。仅管理员可读 | ✅ |
| `admin.webhook.update` | `PUT /api/admin/webhook` | 拒绝写入，409，说明地址只由 `KIT_WEBHOOK_PUBLIC_URL` 配置 | ✅ |
| `admin.webhook.test` | `POST /api/admin/webhook/test` | 对已登记地址再测一次连通，结果写入 `probeStatus` 与 `detail`，不改变登记状态 `status`。尚未登记或没有百炼凭据时 409。不返回签名密钥 | ✅ |

### 管理员认证与旧主体迁移

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `admin.identity` | `GET /api/admin/identity` | 返回当前 `role`、`subject`。管理员 Cookie 会话另返回公开的 `session_id` 与 `expires_at` | ✅ |
| `admin.auth.login` | `POST /api/admin/auth/login` | 管理端密码登录。仅收 username、password，应用管理端开关，写入独立 HttpOnly Cookie | ✅ |
| `admin.auth.exchangeOidc` | `POST /api/admin/auth/oidc/exchange` | Public Client 的单次企业凭据兑换。校验来源、令牌、管理端回调配置和准入后下发 Cookie | ✅ |
| `admin.auth.startOidc` | `POST /api/admin/auth/oidc/start` | 接收 Console 登记的 `{redirect_uri}`，通过 `prompt=login` 要求 Keycloak 重新验证，返回 `{data:{authorization_url,state}}` 并设置临时 HttpOnly Cookie | ✅ |
| `admin.auth.completeOidc` | `POST /api/admin/auth/oidc/complete` | 同一浏览器提交 `{redirect_uri,state,code}`。验证 Keycloak 和已配置的管理员 Group 后设置管理端 Cookie，返回与 Cookie 模式 `admin.identity` 相同的视图 | ✅ |
| `admin.auth.cancelOidc` | `POST /api/admin/auth/oidc/cancel` | 提交 `{state}` 丢弃同一浏览器的登录交易和临时 Cookie，返回 204 | ✅ |
| `admin.auth.activity` | `POST /api/admin/auth/activity` | 接收当前管理员 Cookie 和会话标识，按前台操作续空闲期，返回与 `admin.identity` 相同的会话视图。过期或已撤销为 401 | ✅ |
| `admin.auth.logout` | `POST /api/admin/auth/logout` | 撤销当前管理员 Cookie 会话、关闭对应 SSE、清除 Cookie，返回 204 | ✅ |
| `admin.legacyOwnership.plan` | `POST /api/admin/legacy-ownership/plan` | `{legacy_subject,admin_id?,keycloak_sub?}` 预览旧令牌主体的草稿、终态 Operation 和审计记录，并返回绑定到当前管理员的一次性确认令牌 | ✅ |
| `admin.legacyOwnership.apply` | `POST /api/admin/legacy-ownership/apply` | 提交预览时的迁移参数和 `plan_id`、`confirm_token`。确认口径一致后，在单个事务中转移草稿和终态 Operation，并登记原审计记录的读取范围 | ✅ |

- 员工端与管理端分别按部署开关提供密码和企业登录。密码登录不校验组。企业登录支持 Public 或 Confidential。
  目标端未配置组时不检查组，配置了组则须匹配完整路径，已绑定账号同样先检查。仅旧双组基线沿用无组员工例外。
  企业首登可创建对应账号。管理员企业入口未设组时，所有经认证的企业用户都可成为管理员。
- 启用管理端企业登录后 `GET /api/config` 返回 `adminAuth: {mode:"oidc",redirectUri}`。Console 通过
  `X-Kit-Session: cookie` 恢复会话，后续管理请求还需携带当前 `X-Kit-Session-Id`。
  步骤中的网页来源及回调都要匹配登记值，写请求必须来自可信来源。Cookie 模式排除同时提交 Bearer。
  机器凭据可用于 API 自动化。关闭 Keycloak 时 Console 仅提供已开启的管理员密码入口。
- 新管理员会话空闲 12 小时或登录满 7 天时到期。读取身份只恢复会话，网页通过前台交互上报活动。
  仅旧机密双组部署的企业管理员 Cookie 请求复用最多 60 秒的 Keycloak 用户状态和组成员关系校验结果。到期后，移出管理员组、
  停用、删除或迁移前的旧会话返回 401。无法完成复核时返回可重试的
  `502 provider_error`（`details.reason=oidc_admin_authorization_unavailable`）。退出使用现有会话凭据撤销本次登录。
- 旧主体迁移必须显式确认。管理账号可在 Console 预览并认领旧主体，API 可指定已核实的 `admin_id`。
  旧机密双组部署还可用 `keycloak_sub` 指定目标，预览和确认分别核对目标企业账号状态和管理员组。
  资格不足返回 403，复核服务不可用返回可重试的 502。复核失败保留原归属及尚未过期的确认令牌。
  待执行、发布中、结果待核对、清理待完成或活动批次冲突返回 409。
  预览和确认按管理日志的动作筛选计算审计范围。`audit_count` 是迁移后接手人可查询的旧主体记录数。
  单个旧主体只能迁移一次，原审计仍记录旧主体，仅开放确认范围内的记录。
  接手可编辑批次时，通过原创建批次接口提交 `X-Kit-Draft-Key`，登记新浏览器的清理凭证。

### 管理员调试

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `debug.sessions.createTemplate` | `POST /api/admin/debug/sessions` | `CreateTemplateDebugSessionRequest`：`{remote_agent_id,agent_version?,remote_environment_id?,title?,files?,memory_stores?,vault_ids?}`；`agent_version` 为显式绑定的正整数，省略使用最新版本；环境省略时使用智能体默认环境，不查询环境目录、不传 Provider 环境覆盖；服务端重新校验远端目标及显式资源元数据后按所选版本建会话，来源为 template，不需要项目声明或 Catalog；文件最多 10、记忆库最多 8、密钥库最多 10，只挂载 ID 与配置，不读取凭据 | ✅ |
| `debug.sessions.get` | `GET /api/admin/debug/sessions/:sessionId` | 归属校验后返回详情及附件；source 区分 project/template，项目来源包含声明键及源码 revision/source_dirty，模版来源包含远端环境、记忆与密钥库挂载配置；均含远端 Agent ID | ✅ |
| `debug.sessions.messages.send` | `POST /api/admin/debug/sessions/:sessionId/messages` | 仅支持普通 SendMessageRequest，传 delivery、expected_turn_id、expected_turn_boundary、expected_turn_input_id 或中途附件返回 400。复用就绪、幂等发送及审批检查，不扣员工 Credits | ✅ |
| `debug.sessions.stream` | `GET /api/admin/debug/sessions/:sessionId/stream` | 协议 3.0 实时 SSE，复用共享上游订阅与 after 续传，历史由 `debug.sessions.events` 分页 | ✅ |
| `debug.sessions.events` | `GET /api/admin/debug/sessions/:sessionId/events` | Provider 历史分页，支持 after_id/page_token/limit；正文不落库 | ✅ |
| `debug.sessions.threads` | `GET /api/admin/debug/sessions/:sessionId/threads` | 当前管理员所属调试会话的子 Agent 线程分页，支持 page_token/limit；与体验端共享 Provider 线程合同 | ✅ |
| `debug.sessions.threadEvents` | `GET /api/admin/debug/sessions/:sessionId/threads/:threadId/events` | 当前管理员所属调试会话的子线程完整事件快照分页，最新在前；threadId 仅接受 sthr_*，不落库，客户端转为 ChatProvider 所需正序 | ✅ |
| `debug.sessions.interrupt` | `POST /api/admin/debug/sessions/:sessionId/interrupt` | 停止当前执行，不推断已完成 | ✅ |
| `debug.sessions.tool-approvals.list` / `.respond` | `GET / POST /api/admin/debug/sessions/:sessionId/tool-approvals` | 复用现有审批合同与实时校验；POST 只提交一次 | ✅ |
| `debug.sessions.plan` | `POST /api/admin/debug/sessions/:sessionId/plan` | `{action:delete}` → 一次性确认令牌与删除影响 | ✅ |
| `debug.sessions.delete` | `DELETE /api/admin/debug/sessions/:sessionId` | `{plan_id,confirm_token}` → 删除远端会话与本地索引 | ✅ |
| `debug.files.upload` | `POST /api/admin/debug/files` | multipart file，沿用上传上限/扫描规则，归属当前管理员和 admin_debug 用途 | ✅ |
| `debug.files.download` | `GET /api/admin/debug/files/:fileId/download` | 本人同用途上传或本人调试 Session 的 Artifact（带 session_id）；代理下载。Provider 下载返回 401 时映射为 502 `provider_error` | ✅ |

会话与文件同时校验 `subject + purpose`，员工、不同管理员与不同用途之间均不可借用 ID。
迁移 `007_admin_debug_scope` 将历史 Session 与文件标为 `experience`，不迁移事件正文。
迁移 `015_template_debug_sessions` 为已有调试索引补齐 `source=project`；模版调试使用
独立 template 来源和运行时挂载摘要，project_name/agent_key 为空。所选远端文件经服务端
元数据复核后使用，不记录为当前管理员上传，下载权限仍由既有上传或会话产物归属决定。
迁移 `024_template_default_environment` 允许模版调试省略环境覆盖，完整保留既有会话索引、
运行时配置及用途/来源/归属约束；不改动旧会话的显式环境引用。
消息、流、审批沿用
协议版本校验；管理端请求通过 apiBaseUrl 发往目标服务，并携带目标服务的管理员会话或机器 Bearer。

模版新建与编辑经「选择配置 → 预览调试」后保存；下一步先完成本批资源的 Build/Plan/显式发布及绑定解析，再自动调用 `debug.sessions.createTemplate`。返回配置且运行时不变时保留会话；运行时变更、保存成功或离开向导时清理自建根 Session。
既有调试 API 的主体、用途隔离及资源复核合同保留，不新增后端操作，不修改或应用模版历史配置。
模版详情的「调试」Tab 复用同一调试 API，输入取详情当前版本快照，管理员进入 Tab 后自动创建；切换信息 Tab、
版本或离开详情时沿用本页面所拥有根 Session 的删除 plan 与确认清理；失败保留跨页面重试入口。

### 已保存模版

模版与历史版本接口仍仅返回本地快照。详情信息页按创建页字段顺序展示，并通过既有 Agent 版本、环境、记忆库配置和密钥库详情接口补齐资源信息。
Agent 显式版本按版本读取，旧记录版本仅作只读展示，不能改变运行绑定；环境、记忆条目和密钥元数据为引用对应的当前远端数据，并非模版保存时的正文快照。
这些读取不初始化或发布资源、不修改引用、不创建会话，不把记忆正文或凭据落库。

管理列表与创建预览共用基础配置字段投影；分页快照接口本身仍只读取本地目录。
前端通过既有 Agent 版本接口按当前页去重读取配置（优先运行绑定版本，其次保存时记录版本，无记录才读取当前版本），
通过记忆库、密钥库元数据列表补齐名称，不读取这两类资源的正文或密钥详情，不修改版本绑定。
资源名称展示当前元数据；加载失败可重试，搜索和切页取消旧读取，迟到结果不进入新页。

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `templates.list` | `GET /api/admin/templates` | `search/status/category/limit/page_token` 搜索、上架状态及分类筛选与游标分页；`status` 可选 `listed`/`unlisted`，`category` 可选广场分类，均省略为全部；返回 `TemplatesPage`，关联信息含可选 `listing.listed_at` 最近上架时间；名称或 Agent 名称/ID 匹配，按创建时间及 ID 倒序；仅读本地目录 | ✅ |
| `templates.create` | `POST /api/admin/templates` | `TemplateInput`：`name`、必填 `category`、远端 Agent ID、可选 `remote_environment_id` 与 `agent_version`、文件、记忆、密钥库引用和描述/开场白/示例问题；验证远端资源后写本地目录与第 1 版，返回 201 `TemplateView`；重名 409 | ✅ |
| `templates.get` | `GET /api/admin/templates/:templateId` | 返回最新完整 `TemplateView`（含当前关联的可选 `listing.listed_at`）；不存在 404，不依赖 Provider 在线 | ✅ |
| `templates.versions` | `GET /api/admin/templates/:templateId/versions` | `TemplateVersionsQuery`：`limit` 默认 20、最大 100，`page_token` 绑定模版与上一页末尾版本；返回 `TemplateVersionsPage`：`data:TemplateVersionSummary[]`、`current_version` 与可选 `next_page_token`，摘要含版本、名称、保存时间、智能体及运行时配置；版本降序且包含当前版本，只读本地历史，管理员 可读 | ✅ |
| `templates.version` | `GET /api/admin/templates/:templateId/versions/:version` | 返回 `{data:TemplateVersionView}`；按模版 ID 与正整数版本读取不可变完整配置，`created_at` 为该版本保存时间，不包含当前 `listing/updated_at`；不存在 404，非法版本或跨模版游标 400，不查询 Provider | ✅ |
| `templates.update` | `PUT /api/admin/templates/:templateId` | `TemplateUpdateInput`：编辑或应用历史版本的完整配置（含必填 `category`）加当前 `base_version`；复核资源后原子追加版本并同步关联 Catalog，返回最新 `TemplateView`；版本或名称冲突 409、不存在 404 | ✅ |
| `templates.listing.plan` | `POST /api/admin/templates/:templateId/listing/plan` | `TemplateListingInput`：`{display_name}`，复核模版引用并返回 `PlanResponse`；不写入 Catalog，计划绑定主体、模版、展示名及目标条目状态 | ✅ |
| `templates.listing.confirm` | `POST /api/admin/templates/:templateId/listing` | `TemplateListingRequest`：展示名及 `plan_id/confirm_token`，显式确认后原子创建或重新上架关联条目，返回 `CatalogAgentView`；缺少或无效确认 428，冲突 409 | ✅ |
| `templates.delete.plan` | `POST /api/admin/templates/:templateId/delete/plan` | 无请求体，返回 `PlanResponse`；只读列出软删模版及关联 Catalog 的影响（标记删除；配置、历史版本与用量保留），绑定主体、目标、当前版本和关联条目快照；不访问 Provider | ✅ |
| `templates.delete` | `DELETE /api/admin/templates/:templateId` | `ApplyRequest` 确认令牌；软删：同一事务标记模版与关联 Catalog 的 `deleted_at`，不改上下架状态，配置/版本/关联行与用量账本保留，返回 `{data:{deleted:true}}`；缺少/无效令牌 428、快照漂移 409、不存在（含已删）404 | ✅ |

- 名称去首尾空白后 1–64 字符，在模版目录内精确比较唯一；不会覆盖同名记录。
- `category` 复用 `PlazaCategorySchema`，允许 `general/writing/coding/data/other`；新建与更新
  必须显式提交，缺失、空值或非法值返回 400。UI 默认通用；旧记录及历史缺失该字段时仅在
  读取中回退 `general`，不改写历史。分类独立于 Provider 运行时，不传调试会话接口。
- 列表先按搜索、模版分类和当前关联 Catalog 状态组合筛选，再分页；未关联或关联条目已删除
  均归入 `unlisted`。分类读取模版 `config_json.category`，旧缺失时视为 `general`，不使用
  Catalog 分类；非法分类返回 400，省略代表全部。游标绑定搜索、状态与分类，跨条件复用返回
  400；旧游标缺少分类时仅兼容未设置分类筛选的请求。筛选不改配置或状态，也不查询 Provider。
- `listing.listed_at?: string` 是关联 Catalog 最近一次转为已上架的 ISO 时间。迁移
  `023_catalog_listed_at` 添加可空列，旧记录不从创建或更新时间补齐；缺失时响应省略字段。
  下架、编辑及重复设置已上架均保留，重新上架更新；不属于模版不可变历史配置。
- `agent_version?: number` 为正整数，显式绑定远端 Agent 的运行版本；省略表示创建 Session
  时使用最新版本。保存、调试与上架校验所选版本确实属于该 Agent 且可用，失败不回退最新版本。
  新建模版向导仅提供具体版本，默认取 Agent 列表的合法 `version`，缺失时查询版本列表取
  最大正整数；预览和保存均提交该具体 `agent_version`。后端可选字段及旧数据语义保持兼容。
- 环境可选；`remote_environment_id` 省略表示使用所选智能体的默认环境，拒绝空串或 null。
  不解析或保存默认环境实际 ID，默认环境的可用性由 Provider 建会话时判断；显式覆盖仍复核资源存在性。
  完整更新省略即清除覆盖，同步已关联 Catalog 时转为 null，员工后续会话继续使用默认环境。
  历史版本保留各版是否覆盖的语义，无覆盖时环境 ID 与名称均省略。
  文件最多 10、记忆库最多 8、密钥库最多 10。文件校准名称、大小与挂载路径；
  记忆保存 ID、权限和说明；密钥库仅保存 ID，资源校验不读取凭据或资源正文。
- 展示字段沿用 Catalog 的限制：描述 400、开场白 2000 字，示例问题最多 8 条且每条 200 字。
  这些文案独立于 Provider 配置。输入不接受会话 ID、事件或任意 Provider 属性。
- `TemplateView` 追加 `template_id/created_at/updated_at/version/remote_agent_name/remote_agent_version?/remote_environment_name?`。
  `version` 是本地模版配置版本，始于 1，每次成功编辑递增；`created_at` 保持不变，`updated_at`
  记录本次保存时间，与 `agent_version` 独立。远端名称和 `remote_agent_version` 只是保存时
  元数据快照，不锁定远端状态，也不能作为显式绑定；
  文件、记忆、密钥库和示例问题省略时为空数组。
- 迁移 `016_saved_templates` 创建本地配置目录；模版保存接口本身不创建 Session、上架条目或
  Provider 资源。新建与编辑配置页不创建调试会话；本地资源由进入预览前的独立发布流程准备。
  所有管理身份可读，只有管理员可写，审计使用管理员指纹和模版 ID。
- 迁移 `018_template_versions` 为旧目录回填第 1 版与更新时间；`kit_template_versions` 以
  `(template_id, version)` 保存不可变完整配置快照。模版列表与普通详情只返回最新版，列表不显示版本号；
  独立版本列表和版本详情接口读取历史快照，名称、资源引用及展示配置均来自对应历史记录，
  不混入最新名称或关联状态，不提供覆写历史的接口。应用历史版本复用 `templates.update`，仅投影该版配置字段，
  以当前版本为 `base_version` 追加新版本；保留历史快照、Catalog 身份与上下架状态，不将历史版本号设为当前版本号。
  编辑或应用必须携带读取时的 `base_version`，冲突保留客户端草稿，
  不自动覆盖；资源失效、重名或版本冲突不新增版本。
- `TemplateVersionSummary` 在 `version/name/created_at` 外返回历史快照中的
  `remote_agent_id/remote_agent_name/agent_version?/remote_agent_version?`、
  `remote_environment_id?/remote_environment_name?`、`files/memory_stores/vault_ids` 和 `category`。
  版本时间线直接按点展示这些配置；每页一次读取历史 `config_json` 并按共享 schema 投影，
  不读取当前配置、不逐条请求版本详情或 Provider。展示文案等其余配置仍由版本详情接口提供。
- 迁移 `023_catalog_agent_version_binding` 只新增 Catalog 的 `agent_version` 列，不将历史
  `remote_agent_version` 快照转换为绑定。模版 `config_json` 自然兼容可选字段，旧模版未设置
  绑定时继续使用最新版本，不改动其本地配置版本与历史快照。
- 模版更新、历史追加及关联 Catalog 的运行时/分类/展示配置同步同事务提交；展示名同步模版名
  （截取 60 字），同步 `agent_version` 绑定（省略则恢复最新版本），保留条目 ID、slug、上下架状态及其他运营字段。
  Catalog 同步失败则全部回滚；无关联时不创建条目。员工目录读取同步后的配置，新会话采用
  最新运行时；既有 Session 不会中途替换 Agent、环境或挂载资源。
- `TemplateView.listing?` 为当前关联 Catalog 的 `{catalog_id,slug,display_name,status}`，
  由迁移 `017_template_listings` 的独立关联表维护；列表和详情实时读取本地关联，删除条目后
  不再返回旧关联。
- 上架展示名去首尾空白后 1–60 字符，沿用 Catalog 的名称唯一约束；slug 由服务端以模版 ID
  生成。计划和确认均复核 Agent、环境、文件、记忆库和密钥库元数据，不读取凭据。
  确认映射 `agent_version`、运行时引用、分类、描述、开场白和示例问题，不使用模版的版本展示快照锁定 Agent。
- 取消计划不创建草稿。一个模版最多关联一个现存 Catalog 条目，已上架返回 409；下架后
  重新上架复用原条目，恢复模版运行时、分类与展示配置并保留主题等其他运营配置，计划明确说明。
  token 绑定模版版本、目标配置与 Catalog 当前内容；编辑、改名、换模版、条目漂移或重放不能借旧计划执行。
  事务中同时写入 Catalog 与关联，冲突或资源失效不留下部分条目。
- 模版列表的下架操作使用当前 `listing.slug` 复用 `catalog.listing.plan` 与状态更新接口，
  先自动获取 `status=unlisted` 的计划，用户一次确认后提交；不新增模版下架协议或 Provider 写入。
  下架保留关联，列表状态来自 Catalog 的最新状态；尚未关联条目也展示「未上架」。
- 删除允许已上架与未上架模版；后台自动准备只读计划，弹窗正常正文固定为「是否删除该模版」，
  不显示模版名、`plan.diff` 或影响摘要，用户一次显式确认后执行。失败可在原弹窗展示错误与
  重试入口；重新准备计划成功后仍需显式确认，不自动执行删除。
  模版与关联 Catalog 条目在同一事务软删（标记 `deleted_at`，迁移 `036/037`）：配置、全部
  历史版本与关联行保留，管理面（列表/详情/版本/编辑/上架/删除计划）按不存在处理（404），
  用量区继续展示并带「已删除」标记；不删除 Session、远端 Agent、环境、文件、记忆或密钥库。
  既有会话仍由原归属与 Provider 合同控制，新会话入口不再可用（条目软删后员工端不可见）。
  模版名的唯一约束排除已删行，软删后可重建同名模版；一次性令牌绑定管理员、模版及当前
  配置/关联 Catalog 快照，修改版本、上下架或目录变动后旧计划返回 409；跨主体/目标或
  重放按不存在处理。计划和删除不依赖 Provider 在线。

### 员工权限

Console「智能体管理」列表在操作栏显示「查看详情」「编辑」和「权限管理」。已关联目录条目的智能体可配置权限。
鼠标悬停在 `…` 或点击该按钮可打开「更多操作」菜单，执行调试、上下架和删除。
无当前模版关联的条目可在同页「历史目录条目」中管理授权。授权按 `catalog_agents.id` 配置，
直接授权的候选与写入只接受 `kit_members.type = 'member'`。相同企业身份开通两种账号时，
使用员工账号的独立 `member_id`。组授权复用 `kit_groups` 与 `kit_group_members`。

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `admin.agentAccess.list` | `GET /api/admin/agent-access` | `search/limit/offset` 分页，返回 `{data,total,mode}` 和条目状态。`unlinked_only=true` 查询未关联任何有效模版的目录条目 | ✅ |
| `admin.agentAccess.get` | `GET /api/admin/agent-access/:catalogEntryId` | 返回条目信息、`access_revision`、`member_grants`、`group_grants` | ✅ |
| `admin.agentAccess.patch` | `PATCH /api/admin/agent-access/:catalogEntryId` | `{base_revision,changes}`，每项含 `principal_type`、`principal_id`、`permission`。`null` 撤销授权，版本冲突返回 409 | ✅ |

迁移 `046_agent_access_grants` 新增 `kit_agent_member_grants`、`kit_agent_group_grants`，
分别以 `(catalog_entry_id, member_id)` 和 `(catalog_entry_id, group_id)` 为主键，
约束 `permission IN ('read', 'use')`，并增加按主体反查的索引。
授权更新、目录条目版本 `access_revision` 和审计原子提交。已软删条目仅支持撤销已有授权。
删除组会清理组授权并更新受影响条目的授权版本。移出组后重新计算剩余授权。

### 上架目录（Catalog）

管理端已移除独立上架目录页面；以下接口保留供模版上下架、既有客户端及体验目录使用。
页面移除不删除目录数据，不改变上架确认或新建体验会话合同。

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `catalog.list` | `GET /api/admin/agents` | 全部条目（含未上架） | ✅ |
| `catalog.create` | `POST /api/admin/agents` | 建条目（默认未上架）：body 为 protocol 的 `CatalogAgentInputSchema`（slug/展示名/远端 agent + 可选版本绑定 `agent_version` / 环境 `remote_environment_id` / 默认文件 `files` / 记忆挂载 `memory_stores` / 密钥库 `vault_ids` / 描述/图标/开场白/示例问题/能力/主题/可见性/排序）；`slug`（管理端显示为 ID）与展示名分别在目录内唯一，任一重复返回 `409 conflict`，不更新已有条目 | ✅ |
| `catalog.listing.plan` | `POST /api/admin/agents/:slug/plan` | `{action: "listing", status}` 或 `{action: "delete"}` → `{plan_id, confirm_token, diff, destructive, expires_at}` | ✅ |
| `catalog.setListing` | `PATCH /api/admin/agents/:slug` | `{status, plan_id, confirm_token}` 上/下架；缺令牌 `400`、伪造/重放 `428`（红线：上下架必须 plan → 确认） | ✅ |
| `catalog.update` | `PUT /api/admin/agents/:slug` | 改展示信息与体验页配置（展示名/描述/图标/开场白/示例问题/能力/主题/可见性/排序/版本绑定/环境/文件/记忆/密钥库）；`agent_version` 与 `remote_environment_id` 省略保留、`null` 清除对应覆盖；改名与其他条目重名返回 `409 conflict`，保留自身原名可保存；**status 不在此路径改**，body 里夹带也忽略 | ✅ |
| `catalog.delete` | `DELETE /api/admin/agents/:slug` | 在同一事务内软删条目并解除模版上架关联，需 `{plan_id, confirm_token}`（plan 的 `action:"delete"`）；缺令牌 `400`、伪造 `428`、条目不存在（含已删）`404`。Provider Agent、历史会话与用量账本均保留；slug 与展示名释放后可复用，用量区保留展示并带「已删除」标记 | ✅ |
| `catalog.preview` | — | 体验页预览配置；当前用体验页 `/chat/<slug>` 深链代替 | 🚧 未实现 |
| `catalog.embed` | — | 生成嵌入代码片段（widget） | 📅 后续 |

目录 ID 对应 API 的 `slug` 字段，长度为 3–64 位；首尾必须为英文字母或数字，中间还允许
下划线与连字符。英文字母允许大小写，原样保存并区分大小写，支持直接使用 Provider 的
`agent_...` ID；已有小写连字符 ID 继续有效。创建后 ID 不可修改。

软删释放身份（迁移 `037`）。`slug` 的唯一约束与展示名冲突检查都排除已删行，
删除后可新建同 slug 或同名条目。模版限额和逐日账按稳定的 `catalog_entry_id` 计量，
旧账迁移规则见[协议](./protocol.md#session-月度限额)。
员工端会话分组按会话绑定的条目 ID 展示仍有读取权限的未软删条目，包含已下架的条目。
有读取权的已软删条目会话和空绑定的本人旧会话通过会话列表、搜索与「最近」回看。
同 slug 重建后按新条目独立分组和授权。

展示名按原字符串精确比较，范围包含已上架与未上架条目。历史同名数据不自动改名或删除，
仍可保留原名修改其他信息，但新建和改名不能产生新的重名条目。

`agent_version` 只接受正整数或 `null`：创建时省略或为 `null` 表示使用最新版本；更新省略
保留原绑定，`null` 清除绑定。新体验 Session 从服务端目录读取该配置，经既有 `POST /sessions`
窄入口将显式版本映射为 `agent: {id, version}`，未绑定时传 Agent ID 字符串。失效版本返回错误，
不得静默运行最新版本。`remote_agent_version` 保留兼容旧展示元数据，不参与运行绑定。

条目可指定 `remote_environment_id`，用于此后从体验页创建 Session 时传给 Provider 的
`environment_id`。创建时未选或更新为 `null` 使用 Agent 默认环境；更新省略该字段保留原值。
该字段只存远端环境 ID，不修改 Agent 配置或已有 Session。体验页请求不能自行覆盖环境，
服务端始终从已上架条目解析；远端环境失效时保留 Provider 拒绝，不静默切换环境。

目录 `files?: AttachmentRef[]` 最多 10 项，省略保留已有值，`[]` 清空。保存时逐项向 Provider
验证普通上传来源与 `available` 状态，文件名和大小采用服务端查询结果，拒绝伪造或失效文件。
未填路径时使用 `/mnt/session/uploads/<安全文件名>`；显式路径须为绝对文件路径，不含
`..` 或控制字符，重复文件与规范化后重复路径均返回 `400 invalid_request`。

新体验 Session 先校验成员提交附件的本人归属，再合并服务端目录文件，按 ID 去重，合计
最多 10 项；目录路径优先，成员同名附件自动添加后缀。目录配置不会把共享文件登记为成员
本人上传，不放开直接下载或任意 `file_id` 挂载。更新目录只影响后续新 Session。

目录 `memory_stores?: CatalogMemoryStore[]` 最多 8 项；每项为
`{memory_store_id, access: "read_only" | "read_write", instructions?}`。`access` 省略默认
`read_write`，说明最多 4090 字符（跟随参考表单，比 Provider 的 4096 字符上限更紧），
保存时去首尾空格、空说明省略。省略数组保留，`[]` 清空 Kit 配置；不宣称禁用 Agent 自身
默认资源。保存重新查询记忆库元数据，缺失或已归档返回 `400 invalid_request`，查询失败
返回脱敏 `502 provider_error` 并保留原值，重复 ID 与非法权限也拒绝。

体验端不能提交记忆挂载覆盖：新 Session 仅采用服务端已上架目录的库 ID、权限和说明，
与默认文件及成员本人附件共同组成 Provider `resources`；记忆权限不因成员请求而升级。
记忆库内容跨会话共享，读写挂载可修改原库。空配置不追加记忆资源，不修改已有会话；
`agents.list`、`agents.get`、`plaza.get` 仅输出公开协议字段，不暴露目录记忆配置及说明。
Kit 只读记忆库元数据，不提供记忆内容查询、编辑或创建接口，Kit 数据库不保存记忆内容。
Provider wire、权限和分页依据见 `docs/research/catalog-memory-stores.md`。

目录 `vault_ids?: string[]` 最多 10 项，仅选择当前工作空间已有且未归档的密钥库。省略
保留，`[]` 清空 Kit 配置；ID 去首尾空格，仅接受英文字母、数字、下划线与连字符，避免
SDK 的原样拼接路径被用来访问凭据子路由。重复、超限、失效或归档库返回 `400 invalid_request`，
上游元数据查询失败返回脱敏 `502 provider_error`，失败不覆盖原配置。

新体验 Session 只采用已上架目录的服务端密钥库绑定，向 Provider 发送顶层 `vault_ids`，
与 `environment_id` 及文件/记忆 `resources` 共存。成员请求不能覆盖绑定，公开目录及
广场不返回 `vault_ids`；空配置不追加密钥库，不宣称会清除 Agent 的其他默认配置。
Kit 不查询或复制库内 Credential，不提供创建库、生成密钥或补齐凭据操作。不同库的
凭据名称冲突等运行条件由 Provider 拒绝，不通过读取凭据内容来预判。只存库 ID 的迁移
为 `013_catalog_vaults`；wire 与元数据合同依据见 `docs/research/catalog-vaults.md`。

### 成员管理（本地账号）

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `admin.members.list` | `GET /api/admin/members` | 本地成员公开资料、`groups` 摘要、`usage_summary` 和员工端可选绑定状态 `oidc_bound`、`oidc_sources`；`?search=&limit=&page_token=` 搜索并以不透明游标分页；用量先返回缓存，按需后台刷新当前页成员的全部会话；不返回密码或派生值 | ✅ |
| `admin.members.get` | `GET /api/admin/members/:memberId` | 按稳定 ID 返回 `{data: MemberView}` 公开资料，供成员用量深链恢复；管理员可读，不存在返回 404，不返回密码或派生值 | ✅ |
| `admin.members.create` | `POST /api/admin/members` | 创建成员，字段含 `username`、`display_name`、可选 `email`、`password_mode: auto\|custom` 和可选 `oidc_binding: {sub}`。custom 须带 `password`。成功返回 `{data:{member,initial_password?,oidc_binding?}}`，初始密码仅在选择 auto 时返回。重名或企业账号已有绑定返回 `409 conflict` | ✅ |
| `admin.members.oidcBinding.get` | `GET /api/admin/members/:memberId/oidc-binding` | 查询当前配置的 Realm 绑定，返回 `{data:{issuer,sub,member_id,bound_at}}` 或 `{data:null}`；管理员可读 | ✅ |
| `admin.members.oidcBinding.put` | `PUT /api/admin/members/:memberId/oidc-binding` | `{sub}` 绑定已有成员；同一绑定重复提交幂等，成员或 Keycloak 用户已有其他绑定返回 409；仅 admin 可写 | ✅ |
| `admin.members.oidcBinding.delete` | `DELETE /api/admin/members/:memberId/oidc-binding` | 解绑当前 Realm，幂等 204；撤销该绑定的访问权并关闭对应 SSE；仅 admin 可写 | ✅ |
| `admin.members.usage` | `GET /api/admin/members/:memberId/usage` | `{data: MemberUsageSummary}`；可选 `agent_slug` 和 `catalog_entry_id` 筛选。`refresh=1` 强制调度后台刷新并立即返回当前缓存与进度；管理员可读 | ✅ |
| `admin.members.sessions` | `GET /api/admin/members/:memberId/sessions` | 成员会话累计用量明细，含已删除快照；可选 `agent_slug`、`catalog_entry_id`、`cursor`、`limit`，limit 默认 20、最多 100；返回 `{data,next_cursor?}`；汇总不受明细分页大小限制 | ✅ |
| `admin.usage.templates` | `GET /api/admin/usage/templates` | 以模版为主键聚合体验会话用量：只统计从该模版上架条目发起的会话（跨成员、含已删除）；模版全量返回（含已软删模版，行带 `deleted` 标记），0 会话也出现，行含 `remote_agent_id`（模版绑定智能体，控制台用它按 agent_id 过滤模型/工具用量明细）；与成员用量的 `agent_slug` 明细同口径；`?search=` 过滤模版名/智能体名/模版 ID。读取即登记新会话并按成员后台补采，返回当前缓存；管理员可读 | ✅ |
| `admin.usage.templateSessions` | `GET /api/admin/usage/templates/:templateId/sessions` | 模版会话用量明细（跨成员、含已删除快照）；`?cursor=&limit=`，limit 默认 20、最多 100；行附带成员 `member_display_name`/`member_username`；返回 `{data,next_cursor?}`；模版不存在 404 | ✅ |
| `admin.usage.templateTrend` | `GET /api/admin/usage/templates/daily-trend` | 模版用量逐日趋势（管理端「使用趋势」柱状图）：来自限额账本条目逐日账 `kit_usage_limit_agent_days`，`tokens`=输入+输出 Token 增量、`active_seconds`=执行时长增量，按采集确认日（UTC 日键）归属，自模版限额账本启用起记录、不含更早历史；`?template_id=&days=`，`days` 仅支持 7/14/28（缺省 7），`template_id` 缺省为全部模版条目求和（非模版条目不计入；同一条目被多模版引用时随各模版重复计入，与「全部=各模版求和」一致）；区间零值补全到今天，返回 `{data:{days,from_day,to_day,since_day,data:[{day,tokens,active_seconds}]}}`（`since_day` 为逐日账最早记录日，无记录为 null）；模版不存在 404，管理员可读 | ✅ |
| `admin.usage.templateLimit.get` / `.put` / `.delete` | `GET` · `PUT` · `DELETE /api/admin/usage/templates/:templateId/usage-limit` | 模版限额（月度与日度，同成员限额口径，主体为该模版上架条目下全部成员合计）；PUT body 为 `UsageLimitConfig`（月度与日度两组字段，未设置覆盖时不限量）；超限发送返回 403 `quota_exceeded`；模版不存在 404 | ✅ |
| `admin.usage.summary` | `GET /api/admin/usage/summary` | Provider 侧用量汇总（app-control usage.summary，对应上游 `POST /v1/agentstudio/usage/summary`）：维度由参数决定——传 `session_id` 为 `dimension:"session"`（按会话自身窗口，不传 `time_range`/`granularity`；本地账本已标记删除的会话直接返回零值空汇总、不查询 Provider），传 `agent_id` 为 `dimension:"agent"`，都不传为模版口径：服务端枚举全部模版（含已软删模版）绑定的 `remote_agent_id`（去重），逐个以 `dimension:"agent"` 查询并合并为各模版求和，未绑定模版的智能体不计入，无模版绑定时返回零值汇总；单个智能体查询失败不打挂整个请求，返回已成功部分的合并并在 `data.coverage` 标注 `{complete:false, missing_agent_ids}`（缺省即完整）；`?start_time=&end_time=`（毫秒，缺省最近 7 天）在服务端转成 UTC+8 偏移的 RFC 3339 字符串；返回 `{data:{query_range,data_updated_at,usage:{total,models,tools}}}`，指标统一为 `{value,unit}`（未知为 `null`、已知零值为 `0`；跨智能体合并时任一来源未知即未知，`cache_hit_ratio` 按合并后的 cache_read/input 重算，模型明细按 `model_name` 分组求和、工具明细按 `source`+`tool_name` 分组求和）；模型/工具明细同一次响应返回，无分页、无服务端名称筛选，单次明细合计上限 10 万条；管理员可读 | ✅ |
| `admin.usage.trend` | `GET /api/admin/usage/trend` | 用量分桶趋势：传 `agent_id` 为 `dimension:"agent"`；都不传为模版口径：服务端枚举全部模版（含已软删模版）绑定的 `remote_agent_id`（去重），逐个以 `dimension:"agent"` 查询并按时间桶合并为各模版求和，未绑定模版的智能体不计入，无模版绑定时返回空点（Provider 侧，对应上游 `POST /v1/agentstudio/usage/trend`；单个智能体查询失败不打挂整个请求，返回已成功部分的合并并在 `data.coverage` 标注 `{complete:false, missing_agent_ids}`，缺省即完整；服务端分页游标缺失仍整体拒绝）；`?start_time=&end_time=`（毫秒，缺省最近 7 天）服务端转 UTC+8 RFC 3339；粒度由 `?granularity=` 参数决定（`hour`/`day`/`month`，缺省 `day`；UTC+8 对齐，上游不支持 session 维度）；无数据的时间桶省略而非补零，合并后按 `start_time` 升序；服务端以 `page_size=100` 逐 agent 聚合全部分页后返回 `{data:{query_range,data_updated_at,granularity,points:[{start_time,end_time,usage:{total,models,tools}}],has_more,next_page_token}}`（`has_more` 恒为 `false`；`page_token` 15 分钟过期（上游 410）时清空聚合从第一页整轮重查一次）；管理员可读 | ✅ |

- `member` 包含 `member_id`、`username`、`display_name`、可选 `email`、凭据标志 `has_password`、`oidc_bound`、
  `status: active`、`created_at`、`updated_at`。时间均为 ISO-8601 UTC。
- 用户名去首尾空格并转小写，3–32 个字母、数字、点、下划线或连字符，首字符须为字母或
  数字；唯一约束在数据库执行。显示名称去首尾空格后非空且不超过 32 字符。
- 自定义密码为 8–32 个非空格 ASCII 字符，须同时含大写、小写、数字和特殊字符，且不能
  包含用户名（忽略大小写）。自动生成密码遵循相同规则；密码不 trim、不落明文、不进错误详情。
- 创建响应禁止缓存。密码登录模式的自动密码仅在创建成功页显示一次，自定义密码不回传。
  以 `has_password` 和 `oidc_bound` 判断可用凭据。同一员工可同时拥有两种凭据。
- GET / POST 均要求管理员身份。`member_id` 是 Kit 成员 ID，
  登录后作为 `subjectId`，不自动迁移既有匿名会话或 Credits。
- Console 创建本地成员时提交账号资料与密码设置。配置企业登录后，成员列表的 `oidc_bound` 表示该成员在任一可用员工来源有未撤销的员工绑定。未配置时列表省略此字段。
  注册扩展后，列表和员工会话的 `member` 都以 `oidc_sources` 返回这些绑定的公开 `id` 和 `label`，无绑定返回空数组。管理员角色的绑定不计入。
  Console 展示来源名称并按来源确认解绑，DELETE 显式发送 `X-Kit-Auth-Source`。省略该头仍只操作默认来源。解绑只撤销该绑定的员工会话，保留密码、其他来源与管理会话。
  员工使用密码会话时可关联尚未绑定的来源。旧服务未返回来源列表时，仍按单源绑定标志判断。
  配置了 Realm 但旧版服务未返回该字段时，状态显示为未知。
  管理端 API 继续接受创建请求中的 `oidc_binding`，成员和绑定在同一事务中写入，冲突时整笔回滚。
  恢复已撤销的企业访问时，管理员核实目标成员及当前 Realm 内大小写敏感的 `sub`，调用
  `PUT /api/admin/members/:memberId/oidc-binding`。该接口要求已配置 Realm 且目标成员存在，否则返回 404。
  换绑时先解绑，再绑定新的对应关系。员工随后使用绑定后新签发的 access token 登录。
  绑定和解绑有审计记录并保留账号、会话、用量与限额。

#### 用户组管理

Console「系统 → 成员管理 → 用户组管理」提供用户组搜索和创建。打开「管理组员」后，
可以搜索并分页查看组员和可添加成员。添加、移除组员复用下表中的增量更新接口。

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `admin.groups.list` | `GET /api/admin/groups` | 用户组列表；`search/limit/page_token` 搜索与游标分页 | ✅ |
| `admin.groups.create` | `POST /api/admin/groups` | `{name,description?}` 新建空组；同名 `409 conflict` | ✅ |
| `admin.groups.get` | `GET /api/admin/groups/:groupId` | 用户组详情、成员数量与 revision | ✅ |
| `admin.groups.update` | `PATCH /api/admin/groups/:groupId` | `{name,description?}` 编辑名称和描述；不改变 ID 或成员关系 | ✅ |
| `admin.groups.plan` | `POST /api/admin/groups/:groupId/plan` | `{action:delete}` → `PlanResponse`；展示成员关系和受影响的智能体组授权 | ✅ |
| `admin.groups.delete` | `DELETE /api/admin/groups/:groupId` | `{plan_id,confirm_token}` 确认删除组、成员关系和组授权；组版本变化需重新确认 | ✅ |
| `admin.groups.members.list` | `GET /api/admin/groups/:groupId/members` | 搜索分页本地成员；支持 `membership`，行含 `is_member` | ✅ |
| `admin.groups.members.patch` | `PATCH /api/admin/groups/:groupId/members` | `{add_member_ids,remove_member_ids}` 原子更新成员关系，返回组详情 | ✅ |
| `admin.members.groups.list` | `GET /api/admin/members/:memberId/groups` | 搜索分页用户组；支持 `membership`，行含 `is_member` | ✅ |
| `admin.members.groups.patch` | `PATCH /api/admin/members/:memberId/groups` | `{add_group_ids,remove_group_ids}` 原子更新同一份成员关系，返回 `{data:{updated:true}}` | ✅ |

- 用户组维护需要管理员身份。员工智能体组授权依据当前成员关系计算，见[员工权限](#员工权限)。用户组没有嵌套、
  启停状态或管理员权限；匿名、外部 JWT 不作为可配置成员。
- 组详情包含 `group_id/name/description?/member_count/created_at/updated_at/revision`。
  `group_id` 自动生成且不复用；名称去首尾空格后 1–64 字符、精确比较唯一，描述最多 500
  字符，省略保留原值、空字符串清空。新建组没有成员，升级不自动分配已有用户。
- 分页默认 20 条、最多 100 条，返回 `{data,next_page_token?}`；成员关系查询的
  `membership=included|excluded|all` 默认 included，all 用于搜索多选候选及回显当前关系。
  游标绑定查询条件及目标，换搜索、过滤条件或目标时必须从首页开始。
- 两侧关系写入均为明确的增删集合，省略数组视为空；重复增删幂等，同一 ID 同时增删拒绝。
  每个数组最多 1000 项，全部 ID 存在性校验与关系变化在一个事务中完成，失败无部分写入。
  分页只影响展示，未展示的关系不会被完整替换。
- 删除计划绑定管理员、组及当前 revision；成员变化或组编辑后旧计划 `409 conflict`，
  必须重新审阅。缺少、伪造、过期或重放确认令牌为 `428 confirmation_required`。
  组删除保留用户、登录态、会话、用量和审计历史。
- 管理端成员列表 API 使用 `AdminMemberView`，额外包含 `groups: {group_id,name}[]`；当前界面不展示组摘要。
  创建用户与成员登录沿用 `MemberView`，不返回组信息。用户组写操作不写入智能体操作日志。

#### 成员累计用量合同

- 管理员端「用量」复用 `admin.members.list` 展示成员 Session 累计统计，支持成员搜索与
  游标分页；Session 数包含已删除的成员会话，包括删除前尚未采集用量的会话。列表「刷新列表」重新读取当前页并
  遵守采集 TTL，不强制刷新所有成员，也不将当前页加总标成全局总计。进入成员详情后，
  复用 `admin.members.usage` / `.sessions`，提供 Agent 筛选、明细分页与「刷新用量」强制采集。
- `SessionUsage` 的可选字段为 `input_tokens`、`output_tokens`、`cache_read_input_tokens`、
  `cache_creation_input_tokens`；`SessionStats` 为 `active_seconds`、`duration_seconds`。
  指标均为 Provider 累计绝对值。SDK 公开 `getSession().attributes` 由 Gateway 白名单解析；
  缺失与错误均不能当成零，时长保持秒单位，不读取 SSE 正文推算 token。
- `MemberUsageSummary` 包含 `session_count`、`deleted_session_count`、各指标
  `metrics.{name}.{value,covered_sessions}`、`refreshed_at?`、`refresh_status` 和
  `completed_sessions`。`agents` 始终返回该成员全部会话对应的目录候选
  `{slug, catalog_entry_id, display_name, deleted?}`。同 slug 的新旧条目分别列出，
  已软删条目仍返回展示名并标记 `deleted: true`。未绑定的候选返回 `catalog_entry_id: null`，
  名称无法解析时界面显示 slug。
  指定 `catalog_entry_id` 按条目筛选，显式传 `catalog_entry_id=` 查询未绑定会话，
  仅传 `agent_slug` 则包含该 slug 的全部会话。
  `refresh_status` 为 `idle | refreshing | partial | failed`。无会话返回 0；存在会话但
  某指标全部未知时 `value=null`，部分已知时只汇总已知值并附覆盖数。上次采集成功但本次失败
  可以保留旧数值，成员列表与详情均须同时显示状态和采集时间；即使 coverage 完整，也
  不能将 `partial` / `failed` 的旧值显示成已全部更新。
- 明细包含 `session_id`、`member_id`、`agent_slug`、标题、状态、创建时间、可选 `usage/stats`、
  `captured_at`、`deleted_at`，以及 `pending | complete | partial | failed | not_found`
  采集状态。游标绑定成员、slug 和条目筛选，切换筛选须从第一页开始；汇总与明细使用相同筛选。
  翻页失败时保留本次目标页码与错误，禁用使用旧游标的继续前翻；重试读取同一目标页。
  重试与前后翻页必须保持页码、游标与会话明细对应。
- 统计只关联本地目录中真实存在的成员与 experience 会话，不包含匿名、外部 JWT、管理员
  调试会话。刷新默认 60 秒 TTL，新建的待采集会话可提前触发刷新；同一成员合并任务，最多
  4 个有效采集任务。单个详情等待 15 秒后标记失败并忽略迟到结果；SDK 未提供详情取消信号，
  不保证超时底层 HTTP 已终止。历史记录分批遍历全部会话。此累计统计与月度限额的独立
  基线和增量账本不可混用。
- 成员删除路径的失败返回 `409 conflict`，`retryable=true`，错误详情含
  `stage: stop | capture | delete | finalize`、`execution_stopped`、`deletion_uncertain`。
  停止或保存失败不发送 DELETE；远端删除结果不明时保留快照与写入保护，用户重新生成计划并
  显式确认重试后核实。网络错误后 GET 仍存在不代表 DELETE 被拒；重试采集和重启不能
  丢失此前的删除阶段。发出中断后的保护也不能因 idle 加后续采集失败而解除。
  远端会话仍存在时，输入和输出 token 必须有效并成功落库。上游未提供缓存或时长指标时
  可保存部分快照并明确标记。会话详情明确返回 404 时保留归属、已有数值及采集时间，缺失的用量保持未知。
  完整时序见 `docs/protocol.md`。

### Session 限额（月度与日度）

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `admin.usageLimits.policy.get` / `.put` | `GET /api/admin/usage-limits/policy` · `PUT /api/admin/usage-limits/policy` | 默认配置；PUT `{monthly_tokens,monthly_active_seconds,daily_tokens?,daily_active_seconds?}`（日度缺省不限量，未设置时跟随月度上限约束与展示），返回 `{data:{limits,updated_at?,updated_by?}}`；日度上限不得高于月度上限（Token 与执行时长分别校验，违反 400） | ✅ |
| `admin.members.usageLimit.get` / `.put` / `.delete` | `GET /api/admin/members/:memberId/usage-limit` · `PUT /api/admin/members/:memberId/usage-limit` · `DELETE /api/admin/members/:memberId/usage-limit` | 获取、完整覆盖个人配置（月度与日度整体提交）、恢复默认；PUT 同默认配置 body（含日度跟随月度与「日 ≤ 月」校验，模版限额同规则）；均返回 `{data: MemberUsageLimitView}`，不存在成员 404 | ✅ |

- Token 上限为非负安全整数，时长为非负有限秒数；月度字段均必传，日度字段缺省 `null`（跟随月度上限约束与展示，不做日度拦截），`0` 禁止新增消耗，日度不得高于月度（校验拒绝）。日度按 UTC 日键记账（增量归采集确认日），条目日账与成员逐日账同事务双写；任一启用周期、任一指标达限即拦截后续发送。
  默认均不限量；覆盖配置整体替换默认，恢复默认后重新继承。管理端限额读写需要管理员身份。
  限额写入不记操作日志，所有响应禁止缓存。页面设置和恢复默认均展示差异后由用户确认。
- `MemberUsageLimitView` 含 `member_id/month/reset_at/limits/override`、`tokens/active_seconds`、
  `day_state`（今日限额状态 `{day,reset_at,tokens,active_seconds}`）、`accounting_started_at/refreshed_at?` 与 `daily`。
  指标为 `{limit,used,remaining,status}`，状态是
  `ok | exceeded | unavailable`；未知用量及剩余为 null。远端仍存在的会话须按当前采集判断准入；
  已确认消失的会话按本地最后一次有效计量入账，保留既有月份未知标记。
  `daily` 为近 30 天（含今天，UTC 日键升序、零值补全）逐日 `{day,tokens,active_seconds}` 增量，
  与月账同事务双写、归因到采集确认日，跨天会话有滞后，仅供展示不参与限额判定。
  启用逐日账前的历史增量由一次性迁移按当月每日调用次数占比分摊（当日真实 Token 无法还原，
  属估算），每日总和与当月月账一致；无调用记录的月份保持空缺，之后新增量实时逐日记。
- 范围是本地成员所有 experience 会话，不受 Agent 筛选或页面分页影响。Token 是输入加输出，
  时长为 `active_seconds`；缓存与 `duration_seconds` 不参与限额。任一启用指标 `used >= limit`
  时拒绝后续发送和允许工具执行；拒绝审批、中断与确认删除仍可执行。
- 首次成功采集建基线，不回填启用前历史；UTC 月增量按 Kit 受理轮次的开始月归属，月初重置。
  跨月一轮归开始月。Provider 延迟上报可能归到下一次受理月，不保证按实际发生时间精确切月。
  已运行一轮可超过上限，系统不会自动中断；协议中的不确定发送保护与未知指标规则仍适用。

### 评测浏览（只读）

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `admin.eval.workspaces` | `GET /api/admin/eval/workspaces` | `KIT_EVAL_WORKSPACES` 配置的 workspace 列表（name/skill/runs 数） | ✅ |
| `admin.eval.runs` | `GET /api/admin/eval/runs` | `?workspace=` 下 complete 的 run 摘要（pass_rate/baseline Δ/infra 排除），新→旧；残 run 跳过 | ✅ |
| `admin.eval.runs.get` | `GET /api/admin/eval/runs/:runId` | `?workspace=`；返回逐 case 断言、基线和 `report_html` 原文 | ✅ |

### Credits 配额与提额审批（兼容 API）

以下服务端接口保留兼容；管理员端「用量」展示 Session 用量及 Token/执行时长限额，不提供
Credits 政策、审批、override 或加油包操作。本地成员使用新月度限额，不受这些 Credits 配置
控制。匿名/JWT 的 Credits 记录沿用历史口径。

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `admin.quota.policy.get` / `.put` | `GET /api/admin/quota/policy` · `PUT /api/admin/quota/policy` | 默认月度政策（`-1`=不限量）；PUT 仅 admin，不写入操作日志 | ✅ |
| `admin.quota.overrides.list` | `GET /api/admin/quota/overrides` | 每员工长期上限（含当月 used/packs/remaining） | ✅ |
| `admin.quota.overrides.put` / `.delete` | `PUT /api/admin/quota/overrides/:subjectId` · `DELETE /api/admin/quota/overrides/:subjectId` | 设置/删除 override（删除后回落默认政策） | ✅ |
| `admin.quota.packs.create` / `.delete` | `POST /api/admin/quota/packs` · `DELETE /api/admin/quota/packs/:packId` | 发放/删除当月加油包（仅其 month 内有效） | ✅ |
| `admin.quota.requests.list` | `GET /api/admin/quota/requests` | 审批队列，`?status=pending\|approved\|rejected` 过滤（省略=全部） | ✅ |
| `admin.quota.requests.review` | `POST /api/admin/quota/requests/:id/review` | `{action: approve\|reject, mode?, granted_credits?, note?}`；approve 必须二选一 `mode`（override=改长期上限 / pack=当月加油包），reject 必须带 note；**不走 plan→confirm 闸门**（非 IaC 破坏性动作），不写入操作日志 | ✅ |
| `admin.quota.usage` | `GET /api/admin/quota/usage` | 当月每 subject 用量；`?month=YYYY-MM` 可查历史月 | ✅ |

### 运营与透传

| op | 方法与路径 | 说明 | 状态 |
| --- | --- | --- | --- |
| `operations.list` | `GET /api/admin/operations` | 长任务 Operation 列表；管理端日志页使用 `admin.audit.list` | ✅ |
| `presetPacks.preview` | `POST /api/admin/preset-packs/preview` | 创建页导入抽屉使用的只读配置准备。请求复用 `{remote_agent_id,agent_version?,resources:[{type,resource_id}]}`；重新发现并核验归属、固定版本、元数据和创建页可表示范围，返回 `{data:PresetPackPreview}`，仅含配置引用及安全名称，不含保存 ID/时间。响应 no-store，不写预设包/模版/会话索引，不调用 Provider 写操作。须有管理员身份；400 为无效选择，409 为资源已变化或不可用，502 为 Provider 失败。浏览器只在内存中回填配置，无需预先保存；旧 create/list/get 仅兼容历史保存流程 | ✅ |
| `presetPacks.list` | `GET /api/admin/preset-packs` | 兼容历史保存流程：管理员 读取本地已保存预设包摘要，响应 no-store，不查询 Provider。`search` 最多 200 字，按智能体名称、Agent ID 或预设包 ID 做字面包含匹配；`limit` 默认 10、范围 1–100，`offset` 默认 0、非负整数。按保存时间及 ID 倒序，分页与 total 使用同一过滤条件；返回 `{data:PresetPackSummary[],total}`，摘要只有 `preset_pack_id/remote_agent_id/remote_agent_name/agent_version/created_at/resource_count`，不返回资源明细。当前创建页导入抽屉展示远端智能体列表，不使用此目录；400 表示查询无效，401 表示未认证 | ✅ |
| `presetPacks.create` | `POST /api/admin/preset-packs` | 兼容历史显式保存流程，当前 UI 不调用：管理员可保存预设包；请求为 `{remote_agent_id,agent_version?,resources:[{type,resource_id}]}`，允许空资源列表。重新发现所选 Agent 的资源并核验每个身份，固定提交版本或当前版本，复用目录资源校验核实可用状态与安全元数据；返回 `201 {data:PresetPackView}`。配置仅含 Agent ID/版本、可选环境 ID、文件引用及路径、记忆库 ID/权限、密钥库 ID、安全名称与保存时间，写入 `kit_preset_packs`，响应 no-store。最多一个环境、10 个文件、8 个记忆库、10 个密钥库；无 ID、不支持的类型/文件权限、多文件路径或记忆权限冲突明确拒绝，记忆权限缺省只读。400 表示无效配置，409 表示资源已变化/越出所选 Agent 范围或文件尚不可用。失败不落库，不读取事件/正文/Credential，不创建会话、模版、发布或上架 | ✅ |
| `presetPacks.get` | `GET /api/admin/preset-packs/:presetId` | 管理员 按 ID 读取历史保存的配置引用，返回 `{data:PresetPackView}`，响应 no-store；不重新查询 Provider 或恢复会话，缺失返回 404。兼容旧链接 `/templates/new?preset=<id>`：读取并初始化草稿，展示名称及文案留空，刷新重新读取历史记录。当前 UI 导入使用 `presetPacks.preview` 并只在内存中传递配置，不生成此链接、不写保存记录 | ✅ |
| `operations.get` | `GET /api/admin/operations/:operationId` | Operation 状态、阶段、日志、结果；资源发布可选 publication 逐资源终态与安全 error_details，旧记录缺省兼容；报告不代替成功证明，retryable 不表示可重发 | ✅ |
| `operations.events` | `GET /api/admin/operations/:operationId/events` | Operation 完整状态快照 SSE；连接即发送当前状态，终态发送 done；刷新可按 ID 恢复，不重发执行请求 | ✅ |
| `admin.audit.list` | `GET /api/admin/audit` | 当前管理身份的操作审计日志，管理端「日志」页使用。`limit` 默认 100、范围 1–200，`offset` 默认 0、非负整数；服务端按已认证的管理员主体过滤后再分页及统计 total，不允许客户端指定其他主体，写入与查询共用智能体五类操作白名单：`templates.create/update/delete/listing` 与 `catalog.create/update/delete/list/unlist`（旧目录兼容入口）。其他动作不写入；排除其他管理员、成员、无主体及历史非白名单记录。按 ID 倒序返回 `{data:AuditLogView[],total}`，单条含 `id/at/subject/action/target/detail`（detail 保留可空 JSON 字符串，兼容历史记录）。管理员 均只可读本人记录，响应 no-store；管理员主体为令牌指纹 `admin:<role>:<8hex>`，不含令牌原文，页面不展示操作人。智能体新建/编辑/删除及上下架成功后记录动作、目标与脱敏名称快照，编辑附配置版本，删除后日志保留；不记录配置正文或凭据 | ✅ |
| `admin.metrics` | `GET /api/admin/metrics` | Prometheus 文本指标；label 只有路由模板/方法/状态码，绝不含令牌、事件正文与用户输入 | ✅ |
| `remote.agents.list` | `GET /api/admin/remote/agents` | Provider 侧完整 Agent 列表；服务端通过 SDK 的百炼 MA Agent List 沿 Provider 游标读取全部页并按 ID 去重，返回 `{data: [{agent_id,name,version?,is_coordinator?}]}`，其中 `version` 是当前元数据而非运行绑定，`is_coordinator=true` 标记非空协调名册，供基础配置排除嵌套协调 Agent，不返回完整名册；导入预设包的首个智能体模块按完整结果在浏览器内每页展示 10 条名称、ID、版本，不按 Kit 模版或上架状态过滤；新建模版第一步按名称/ID 搜索并在浏览器内每页展示 10 条；不改变 Provider 资源 | ✅ |
| `presetPacks.agentResources` | `GET /api/admin/preset-packs/agents/:agentId/resources` | 预设包只读发现，管理员 可读，响应 no-store。SDK 按 `agent_id` 遍历全部可见会话并按 ID 去重，最多并发 4 个会话读取详情与全部运行时挂载页；核验列表/详情归属，合并环境、密钥库、创建资源与当前挂载引用。返回 `{data:PresetPackAgentResources}`，含 `agent_id/complete/sessions`；各会话仅有 ID、状态、可选时间、资源数组及可选安全错误摘要。资源只含类型、资源/文件/记忆/环境/密钥库引用、脱敏仓库 URL、挂载路径、权限和 session/runtime 来源，按同会话引用、路径及权限去重，保留不同权限供导入冲突校验。会话列表失败返回 502；个别资源分页失败保留已读各页及会话配置并标记 complete=false，不伪装完整。404 表示 Agent 不可访问；不查询事件、资源正文或凭据，不返回标题、变量或原始属性，不补写本地索引，不恢复删除或卸载历史 | ✅ |
| `remote.agents.versions` | `GET /api/admin/remote/agents/:agentId/versions` | 指定 Agent 的全部实际版本，返回 `{data:[{version:number}]}`；经 SDK 公开接口读取全部页，正整数版本去重后降序，异常或循环分页报错；只投影版本号，不下发 Provider 原始配置；模版第一步打开版本选择时按需查询，Agent 列表缺失合法版本号时自动查询以取得具体默认版本 | ✅ |
| `remote.agents.version` | `GET /api/admin/remote/agents/:agentId/versions/:version` | `RemoteAgentVersionDetail`：精确历史版本的 `agent_id/name/version/created_at?/description?` 与 `configuration`（模型、指令、工具、Skill、MCP、multiagent）；SDK 公开接口按指定版本读取并校验 ID/版本一致，缺失或归档 404，不回退最新版；Skill 缺名引用按其版本补充名称，无版本时读当前元数据，补名失败保留引用，不改变绑定；只投影允许字段；description 与 instructions 按原文返回、展示和复制，不参与通用脱敏或 URL 裁剪/规范化，其原有占位符不表示受损。其他字段在服务端脱敏凭据、请求头、环境变量、命令参数与 URL 认证/查询信息，不下发原始 attributes/metadata。其他字段发生转换时附 `redacted_fields`，仅含受控配置区名 `name/description/model/instructions/tools/skills/mcp_servers/multiagent`；名册的 Provider 字符串 ID 或 `{type:agent,id}` 无损转为 `{agent_id}`，Self 的 id:null/version:null 按未设置省略，支持导入/另存；非空成员身份/版本及未知扩展保留以便明确拒绝有损复制；有损展示值即使无占位符也禁止另存，原版本仍可使用；管理员 可读，抽屉展开单版时按需查询 | ✅ |
| `remote.environments.list` | `GET /api/admin/remote/environments` | Provider 侧完整环境列表 `{data:[{environment_id,name}]}`，供上架表单与新建模版环境导入抽屉按名称/ID 搜索选择；SDK 按游标读取全部页并按 ID 去重，无名称时回退 ID；缺失或重复游标报错，不返回截断列表；新建模版选择仅保留在页面草稿中 | ✅ |
| `remote.environments.get` | `GET /api/admin/remote/environments/:environmentId` | `RemoteEnvironmentDetail`：环境 ID/名称、可选描述/作用域/版本/类型/时间、`package_status`（仅 `building` / `ready`）、逐项脱敏的字符串 `metadata`，以及 `configuration` 内的类型、网络策略、apt/pip/npm/go/cargo/gem 软件包、脱敏变量与脚本标记；`copy_restricted_fields` 以受控字段路径标记有损投影或表单无法复制的配置，原环境仍可直接使用；描述 null 不算投影损失，作用域不作为复制限制，SDK 支持且未脱敏的网络策略允许复制，可选 null 字段规范化为省略；UI 展示概览、网络策略、预装包和元数据。经 SDK 公开详情接口读取并验证 ID，缺失或归档 404；只从 attributes 补充已知包状态，未知不填；每层按白名单投影，敏感元数据值、变量值和脚本统一为 `[redacted]`，其余文本与 URL 脱敏，不返回原始 config/attributes/metadata；管理员 可读，不创建会话、不改变环境选择 | ✅ |
| `remote.files.list` | `GET /api/admin/remote/files` | 已上传文件完整列表 `{data:[{file_id,filename,size?,status?,available}]}`，供上架表单与新建模版运行时步骤选择；SDK 遍历所有页并过滤普通上传来源，保留不可用状态供禁用；排除输出和 Session 内部副本，不返回下载 URL 或原始属性；模版文件选择仅保留页面引用 | ✅ |
| `remote.memoryStores.get` | `GET /api/admin/remote/memory-stores/:storeId` | 返回 `MemoryStoreConfiguration`：`{memory_store_id,name,description,entries:[{key,content}],copy_restricted_fields?}`。仅管理身份显式导入后调用，先核验未归档库及 ID，SDK 公开接口以 20 条分页并遍历子目录、按 ID 去重，缺少正文时补读并核验路径/归属/SHA；缺失或循环游标、缺正文、重复路径、读期间变化、超出 1000 项/单项 100 KiB/总计 512 KiB 时拒绝不完整复制。只投影名称、描述和条目路径/正文，凭据式文本脱敏并标记不可复制，读写共用规则覆盖 JSON/YAML 引号及转义值，不返回 metadata/actor/原始错误。no-store，不落库、审计或日志，不修改原库，选择列表与会话挂载不调用。无效 ID 400、缺失/归档 404、读取不完整 502 | ✅ |
| `remote.memoryStores.list` | `GET /api/admin/remote/memory-stores` | 未归档记忆库完整列表 `{data:[{memory_store_id,name}]}`，供上架表单与记忆库配置导入抽屉搜索选择，以及运行时资源详情在条目快照不可读时重新核验原库是否仍可引用；SDK 公开元数据接口遍历全部页，按 ID 去重，无名称回退 ID，缺失或循环游标报错；仅管理端可读，不读取记忆内容；模版配置仅保留页面草稿 | ✅ |
| `remote.vaults.list` | `GET /api/admin/remote/vaults` | 未归档密钥库完整列表 `{data:[{vault_id,name}]}`，供上架表单与模版密钥库配置导入抽屉选择；SDK 公开接口完整分页并按 ID 去重，`display_name` 缺失回退 ID，异常分页报错；只返回库 ID 与名称，不读取凭据列表或内容；模版选择仅保留页面草稿 | ✅ |
| `remote.vaults.get` | `GET /api/admin/remote/vaults/:vaultId` | `RemoteVaultDetail`：`{vault_id,name,credentials:[{credential_id,name,secret_name,allowed_hosts}]}`。仅 管理员 显式查看或在模版表单展示已导入库时调用；校验安全 ID、SDK 返回 ID 一致、库未归档，再经 SDK 公开 runtime provider 的 `listCredentials` 查询所有页并按密钥 ID 去重。只投影展示字段并脱敏文本，不返回密钥值、auth、metadata、注入配置或原始错误，不缓存/落库/写资源。缺失或归档 404，无效 ID 400，Provider 故障 502；选择列表、绑定校验和会话创建不调用此接口 | ✅ |
| `remote.skills.list` | `GET /api/admin/remote/skills` | 管理端 Skill 候选只读列表，查询参数 `source=official/custom`（默认 `custom`），`{data:RemoteSkill[]}` 含 `skill_id/name/description?/source/status/latest_version?/available`。SDK 公开列表按来源读取全部游标页并去重，缺失/循环游标拒绝返回截断结果；前端按名称/ID 搜索。名称和描述脱敏，不下发 attributes、正文或下载链接；仅 `active` 且存在明确版本时可选择。新建 Agent 保存 `{type,skill_id,version}` 固定版本引用，经 SDK 公开详情与精确版本元数据复核 ID、来源、版本和生效状态，缺失/失效拒绝且不回退最新。管理员 可读，查询和保存校验均不创建资源、不下载 Skill、不 Build 或发布 | ✅ |
| `deployments.list` / `.run` / `.pause` / `.unpause` / `.runs` | `GET|POST /api/admin/deployments…` | 透传；run/pause/unpause 需确认令牌 | 📅 后续 |

## 跨层接口

| 接口 | 定义位置 | 消费方 |
| --- | --- | --- |
| `ProviderGateway` | `apps/server/src/gateway/types.ts` | Service、`SdkGateway` 与 `MockGateway` |
| `BailianCredentials` | `apps/server/src/config.ts` | Nest 依赖装配、Gateway 构造 |
| `IdentityProvider` | `apps/server/src/utils/identity-types.ts` | 服务端身份合同 |
| `StoreDatabase` | `apps/server/src/store/database.ts` | 为各业务 Service 提供绑定当前事务的 TypeORM EntityManager，三库适配负责连接、建库及迁移 |
| `EventBuffer` | `apps/server/src/utils/event-buffer.ts` | 内存实现，预留 Redis adapter |
| `KitClient` | `packages/sdk/src/providers/kit/client.ts` | SDK 各功能 `/hooks` hooks、仓库脚本、测试 |
| `ClientOperations` | `packages/sdk/src/providers/kit/client.ts` | 显式 Client 的可选请求映射；复用 Request/BackendOperation 与现有 DTO，缺失能力不回退固定路由 |
| 组件调用流程 | `packages/sdk/src/sessions/`、`files/`、`chat/composer.ts`、`usage/` | Web、各功能 React hooks 与外部前端；目录、附件、首次发送、详情、产物和额度恢复，不新增 server op |
| `ArtifactHost` | `packages/sdk/src/files/artifacts.ts` | 宿主注入预览与保存回调；SDK 不访问浏览器交互 API，不携带身份配置 |
| `ChatProvider` | `packages/sdk/src/providers/contract.ts` | Controller；五项必需操作、可选线程列表/事件查询与消息转换策略 |
| `MessageTransformer` / `ChatMessage` | `packages/sdk/src/messages/` | Provider 定义转换，Chat 调用并持有结果，UI 消费消息 |
| `HostCapabilities` | `apps/web/src/lib/host.ts` | 壳注入 `window.__OPENAGENTPACK_KIT_BRIDGE__`，浏览器 fallback；不进入 SDK |
