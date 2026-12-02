# apps/server — Kit Server

OpenAgentKit 的服务端：用 Hono 包装百炼 Managed Agent，向体验页提供数据面 API，
向管理端提供控制面 API。运行时使用 Node.js 24 或更新版本，支持内置 SQLite、外部 MySQL 和 PostgreSQL。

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
- **身份与归属**：支持 OIDC 与成员登录，数据面按 `subjectId` 过滤；管理端区分 `admin` 与只读
  `auditor`。

## 快速开始

在 macOS 或 Linux 上，从仓库根目录运行下面两条命令即可启动 Server 和本地 Keycloak。

```bash
pnpm install
pnpm dev server
```

需要生成随机 Kit 管理员令牌或接入真实百炼时，可以用 `pnpm start server` 引导创建根 `.env`。
已有 `.env` 会原样复用。`pnpm start` 同时启动 Server、体验页与管理端。

只跑已构建的服务端：

```bash
pnpm --filter @openagentpack/kit-server build
node apps/server/dist/bin.js
```

`pnpm dev` 会从仓库根 `.env` 读取配置；单独用 `pnpm --filter ... dev` 时也会加载根 `.env`。

## 常用配置

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | HTTP 端口 |
| `ADMIN_TOKEN` | 空 | 管理端 bearer token；本地示例为 `change-me`，生产必须替换 |
| `KIT_ADMIN_TOKENS` | 空 | 追加 `token:admin` / `token:auditor`，逗号分隔 |
| `BAILIAN_API_KEY` | 空 | 百炼凭据，仅存在于服务端 |
| `BAILIAN_BASE_URL` / `BAILIAN_WORKSPACE_ID` | 空 | 二选一，用于定位 workspace |
| `KIT_AGENTS_CHAT_ENABLED` | `false` | 开启本地成员的新建基础文本会话试点 |
| `KIT_AGENTS_CHAT_BINDINGS` | 空 | JSON 对象，使用 Catalog slug 作为键，Agents API Agent ID 作为值 |
| `KIT_AGENTS_CHAT_FILE_ROOTS` | 空 | 按 Catalog slug 配置共享只读目录和成员目录，可按成员授权文件写入和本机命令 |
| `KIT_MA_CHAT_FILE_ROOTS` | 空 | 原生 MA 会话的本机工具，按 Catalog slug 和本地成员 ID 授权目录、写入及 Bash |
| `BAILIAN_AGENTS_BASE_URL` | 由工作空间推导 | 兼容 API HTTPS 地址，默认路径为 `/compatible-mode/v1` |
| `KIT_GATEWAY` | `auto` | `auto` 有凭据走 SDK、否则 mock；也可显式 `mock` / `sdk` |
| `KIT_AUTH_MODE` | 开发入口 `oidc`，独立服务 `member` | macOS / Linux 开发时可显式选 `member` 或 `anonymous` |
| `KIT_KEYCLOAK_ENABLED` | `true` | 设为 `false` 时关闭本地 Keycloak 联动启动与 OIDC 接入，`oidc` 回到 `member` 登录 |
| `KIT_OIDC_PASSWORD_LOGIN` | `false` | 在 `oidc` 模式下设为 `true`，体验页同时提供 Kit 用户名密码和企业登录 |
| `KIT_OIDC_ISSUER` | 空 | Keycloak Realm issuer，形如 `https://sso.example.com/realms/kit` |
| `KIT_OIDC_CLIENT_ID` | 空 | Web 的公开 OIDC 客户端 ID |
| `KIT_OIDC_AUDIENCE` | 空 | Kit API 的 access token audience，须与 Web 客户端 ID 不同 |
| `KIT_KEYCLOAK_USERS_URL` | 按 issuer 生成 | Console 创建用户页使用的 Keycloak 用户管理页完整链接。可覆盖独立管理域名及路径 |
| `KIT_KEYCLOAK_HOME` | 按需下载官方发行包 | 可指定已解压的 Keycloak 目录，相对路径以仓库根为基准 |
| `KIT_KEYCLOAK_JAVA_HOME` | 优先复用兼容 Java | 可指定 Java 路径。`JAVA_HOME` 与 `PATH` 均无兼容 Java 时下载本地 Temurin 21 |
| `KIT_KEYCLOAK_ADMIN_FILE` | `.scratch/keycloak-bootstrap-admin.json` | 本地管理员 JSON，字段为 `username` 与 `password`。已有本地实例可指向现有管理员文件 |
| `KIT_DATA_DIR` | `.data` | 本地数据目录，默认 SQLite 文件位于此处 |
| `KIT_DB_DRIVER` | `sqlite` | 可选 `sqlite`、`mysql` 或 `postgres`（别名 `pg`） |
| `KIT_DATABASE_URL` | 空 | 使用 MySQL 或 PostgreSQL 时填写所选数据库的连接地址 |
| `KIT_CORS_ORIGINS` | 本地开发来源 | 跨域白名单，支持 `http://127.0.0.1:*` loopback 通配 |
| `KIT_EVAL_WORKSPACES` | 空 | 管理端评测浏览的 workspace 根目录，逗号分隔 |

完整配置与限制参数见 `src/config.ts` 与根 `.env.example`。凭据不会下发浏览器，也不会写进日志。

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

1. 创建 `kit` Realm 和 `kit-web` OpenID Connect 客户端。关闭 Client authentication，
   启用 Standard flow 和 PKCE S256，关闭 Direct access grants 与 Implicit flow。
2. 客户端的 Valid redirect URIs 填写体验页的准确地址，含路径，省略查询和片段，本地默认
   `http://127.0.0.1:5173/`。Web Origins 填写同一体验页的源（如
   `http://127.0.0.1:5173`），同时在 Kit 的 `KIT_CORS_ORIGINS` 放行部署的 Web 和
   Console 源。Keycloak 默认用 RS256，使用包含 `sub`、`jti` 和 `azp` 的常规 JWT access token。
3. 为客户端添加 Audience mapper。将 Included Custom Audience 设置为 `kit-api`，
   开启 Add to access token，关闭 Add to ID token。
4. 在 Kit 配置中加入这三个变量并重启，保持现有登录模式完成预绑定：

   ```dotenv
   KIT_OIDC_ISSUER=http://127.0.0.1:8080/realms/kit
   KIT_OIDC_CLIENT_ID=kit-web
   KIT_OIDC_AUDIENCE=kit-api
   ```

   issuer 须与 Keycloak 的 discovery 文档和令牌 `iss` 精确一致。HTTP 仅支持回环地址。
5. 在 Kit Console 的「创建用户」中填写 Keycloak Users 页中的用户 ID（默认 `sub`），
   一次提交即可创建成员并绑定。已有成员可在成员列表选择「企业绑定」。绑定完成后设置 `KIT_AUTH_MODE=oidc` 并重启 Kit，
   体验页即可使用「企业登录」。换绑后需使用绑定完成后签发的令牌。

创建用户页的 Keycloak 链接默认沿用 `KIT_OIDC_ISSUER` 的域名、端口和路径前缀，打开对应 Realm 的用户管理页。
如果 Keycloak 配置了独立管理域名或管理入口，在 Kit Server 设置 `KIT_KEYCLOAK_USERS_URL` 指向完整用户管理页，例如
`"https://sso-admin.example.com/admin/master/console/#/kit/users"`。在 `.env` 中用引号保留 `#` 后的路由。

如需同时提供 Kit 成员密码和企业登录，在 `.env` 设置 `KIT_OIDC_PASSWORD_LOGIN=true` 并重启 Server。
成员密码由 Kit Console 创建成员时设置，企业登录沿用 Keycloak 用户与成员绑定。

员工退出只结束本次 Kit 登录，Keycloak SSO 会话继续有效。接入钉钉或飞书时，在 Keycloak
配置上游身份代理并将上游账号关联到已绑定的 Realm 用户，Kit 侧继续校验同一 issuer 和 subject。

### 开发时联动启动

macOS / Linux 的开发入口在未配置认证模式和 issuer 时默认启用本地 OIDC。
Keycloak 监听 `127.0.0.1:8180`，自动创建缺失的 `kit` Realm 和 `kit-web` 客户端。
客户端使用 PKCE S256 与 `kit-api` audience。Web 与本地 Keycloak 共用 `KIT_WEB_DEV_PORT`，
React 体验页默认使用 5173，Vue 体验页使用 5175。两端均登记 localhost 与 127.0.0.1 的精确回跳地址。端口被占用时 Web 启动会报错，
可在根 `.env` 或启动命令中指定其他端口。首次启动会登记对应地址，后续启动也会补齐已有本地客户端
的回跳地址和 Web Origin。只配置 `KIT_AUTH_MODE=oidc` 也会采用这些默认值。
设置 `KIT_KEYCLOAK_ENABLED=false` 后，启动器直接启动 Kit Server，`oidc` 模式使用 Kit 成员登录。

首次运行用 `curl` 从 GitHub 下载固定版本的 Keycloak（约 166 MiB），通过 SHA-256 校验后用
`tar` 解压。已有 Java 17、21 或 25 会被复用。macOS 和使用 glibc 的 Linux 在 x64 / arm64 上
没有兼容 Java 时会下载 Temurin 21。
发行包、下载的 Java 和 Keycloak 数据保存在 Git 忽略的 `.scratch/keycloak/`。
本地管理员凭据生成在 `.scratch/keycloak-bootstrap-admin.json`，权限为 `0600`。
重启时复用这些文件以及已有的 Realm 和客户端。

已有本地实例可在根 `.env` 指定包含 `bin/kc.sh` 的 `KIT_KEYCLOAK_HOME`、回环 issuer 和
`KIT_KEYCLOAK_ADMIN_FILE`，以便启动时查询和补齐资源。设置 `KIT_AUTH_MODE=member` 或
`anonymous` 即可使用对应的开发登录模式。接入独立部署的 Keycloak 时，填写完整 OIDC 连接参数。

Realm 就绪后以 `tsx watch` 启动 Kit Server。先在 Keycloak 创建员工账号，再在 Kit Console
创建或编辑企业绑定。源码热重启只重启 Kit，退出开发命令会结束本次启动的 Keycloak 进程。

### Agents API 试点会话的本机工具

试点入口随创建发送首条文本。成员和模版的执行时长限额须为空。
试点开关只控制新建会话。关闭后保留兼容 API 的地址和服务端凭据，既有 Beta 会话仍按持久来源访问。

已绑定的条目可按 slug 配置只读共享目录。具有本机目录授权的成员新建对话时，Kit 使用 `openai_hosted`
启用百炼沙箱，并在会话中注册 `local_glob`、`local_grep` 和 `local_read`。
百炼的沙箱内置工具使用沙箱文件系统。`local_` 文件工具访问 Kit Server 所在机器的授权目录，
文件路径和文本作为工具结果发给百炼。没有本机目录授权的纯文本会话使用 `environment.type=none`。

在 `member_roots` 中用成员列表的 `member_id` 配置专属目录，其余成员使用可选的 `shared`。
字符串路径授予只读权限。对象的 `path` 是读取根目录，`writable_roots` 是其中显式授权写入的目录，
可以是读取根目录本身。目录使用绝对路径且应预先创建。新会话只有在可写目录列表非空时，
才登记 `local_write` 和 `local_edit`。单文件最大 64 KiB，写入与编辑遵循 SDK 的版本合同。

```dotenv
KIT_AGENTS_CHAT_FILE_ROOTS='{"demo":{"shared":"/srv/kit/shared/demo","member_roots":{"member_example":{"path":"/srv/kit/projects/demo","writable_roots":["/srv/kit/projects/demo/drafts"]},"member_reader":"/srv/kit/projects/demo","member_shell":{"path":"/srv/kit/projects/demo","bash":true}}}}'
```

将示例成员键换成实际 `member_id` 并重启服务。`member_shell` 从 `demo` 新建 Beta 会话时，选择一个已授权的本机目录，且宿主支持工作区隔离，Kit 才会注册 `local_bash`。选择单个文件或留空时仍可使用本机只读工具。原生 MA 的成员授权见下节。

成员在审批卡上查看完整命令、可读写的本机目录、命令起始目录、Shell、可执行文件及超时，再逐条允许或拒绝。允许后，命令在运行 Kit 的机器上执行，可读写当前选中的目录，并可读取所需的系统程序和运行库。本机命令的目录授权独立于文件工具的 `writable_roots`。拒绝会向 Agent 返回拒绝结果。
选择项目目录后，可以在聊天中要求「启动项目」。批准带有「持续运行」的命令，使用任务卡中的本机地址打开项目，或查看最近日志、停止任务。关掉聊天后进程继续服务。更换本次会话的工作区或退出 Kit 会停止服务。

若执行或回填结果不明，刷新可查询该调用的状态，同一调用不会再次启动命令。

文件工具接受授权范围内的相对路径、绝对路径及 `~` 路径。`~` 指 Kit Server 进程用户的主目录。
选择已配置工具的 Beta Agent 时，Kit 将可按 Session 合同提交的工具与本机工具一同注册。显式函数名冲突时，
Kit 在建会话前返回冲突名称。新会话用 `local_glob({ pattern: "**/*" })` 列出授权目录内的文件。旧会话的列表调用沿用原名称和分页格式，`read_local_file` 保留纯文本结果。
工具参数、返回值和版本示例见 [本地工具 SDK](../../packages/collaboration-sdk/docs/node-tools.md)。

### 对话页选择本机工作区

用本机浏览器访问 localhost 并以已有目录授权的成员身份登录。点击输入框旁的「选择工作区」打开系统选择器。macOS 可在同一个窗口选择文件或目录，Windows 和 Linux 默认选择目录，各平台也可从旁边的菜单单独选择文件。系统选择器在运行 Kit 的电脑上打开，新会话与已有会话都可使用。macOS 使用系统选择面板，Windows 使用 PowerShell 的桌面对话框，Linux 图形桌面需要 Zenity 或 KDialog。

选择会按会话保存。三个只读本机工具将选中的目录作为起点，选中文件时只访问该文件。清除选择后恢复成员原有的读取范围。文件写入和编辑仍遵循 `writable_roots`。已登记的 Shell 只能在当前选中目录有效时运行；切换目录后须重新审批待执行的命令。[工作区接口](../../docs/interfaces.md#选择本机工作区)

### 原生 MA 会话的本机工具

在服务端设置以下变量，将示例中的条目标识、成员 ID 和绝对路径替换为实际值。配置随服务重启加载。

```dotenv
KIT_AGENTS_CHAT_ENABLED=false
KIT_MA_CHAT_FILE_ROOTS='{"demo":{"member_roots":{"member_reader":"/srv/kit/projects/demo","member_developer":{"path":"/srv/kit/projects/demo","writable_roots":["/srv/kit/projects/demo/src"],"bash":true}}}}'
```

该成员从 `demo` 新建原生 MA 体验会话时，Kit 读取 Agent 版本的工具配置，在本次会话追加
`local_glob`、`local_grep` 和 `local_read`。`member_developer` 还可在 `writable_roots` 内写入及编辑文件。在支持工作区隔离的 macOS 上，该成员建会话时选中目录即可使用 `local_bash`。成员批准启动命令后，由 Kit 在所选目录运行并向 MA 回传结果。
Agent 自身的工具继续可用，重名时建会话返回冲突。已有会话只使用创建时登记的工具。
文件位于运行 Kit 的机器上，工具返回的相对路径和文本会发给百炼。移除成员目录配置并重启后，
该成员已有会话也会失去对应目录的访问权限。

### 选择数据库

也可以用 `$kit-database` 让 coding agent 按项目配置接入数据库并核对启动结果。[数据库接入 Skill](../../assets/skills/kit-database/SKILL.md)

默认启动使用 `KIT_DATA_DIR/kit.sqlite`。如需外部数据库，先创建 Kit 专用库，并授予连接账户
在该库中建表和读写的权限。在根 `.env` 或服务端进程环境中设置以下一组变量，重启后会在所选库中初始化表结构。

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

修改 [共享表结构](src/store/schema/definition.sql)。例如给 `kit_members` 加一个可空的 `remark TEXT`，
在该表的声明里加上这一列，并从仓库根目录运行：

```bash
pnpm --filter @openagentpack/kit-server db:generate --name add_member_remark
pnpm --filter @openagentpack/kit-server db:check
```

开发时主动运行 `db:generate` 登记版本并查看三库 SQL。提交共享定义、更新后的迁移清单、
版本快照和显式步骤。`db:check` 校验这些来源及其可生成的迁移。

`schema/generated/` 是本地生成目录。构建、开发启动、类型检查、测试和 OpenAPI 生成都会先按已登记的
版本渲染产物。也可以单独运行 `pnpm --filter @openagentpack/kit-server db:render` 查看 SQL。
构建后的 `dist/schema/` 提供三库迁移 SQL 和结构快照。部署启动时，服务自动执行所选库待处理的
迁移，并登记结果。

新增表、可空列、带常量默认值的非空列和普通索引可由工具生成。
改名、改类型、删除或回填旧数据时，给生成命令追加 `--steps <JSON 路径>`。JSON 的 `steps` 按顺序列出步骤。
每步填写 `kind`（`ddl` 或 `data`）及 `sqlite`、`mysql`、`postgres` 三个 SQL 字段。
MySQL 的每个 DDL 步骤只写一条原子语句。SQLite 需要重建被外键引用的表时，在 JSON 顶层设置
`sqliteRebuild: true`，迁移将在提交前检查外键。

三库按 [迁移清单](src/store/schema/manifest.json) 的条目顺序执行。原有 36 条在
[history/](src/store/schema/history) 中逐条保存。生成命令会将新版本追加到同一份清单，并在
[versions/](src/store/schema/versions) 保存版本快照和显式步骤。新库从 `001_init` 回放历史，
已有库从各自的迁移记录接续。

## 代码结构

```text
src/app.ts          Hono 应用与中间件装配
src/bin.ts          进程入口
src/config.ts       环境变量解析与校验
src/routes/         数据面与控制面 HTTP 路由
src/services/       业务编排、plan/确认、审计、采集与删除
src/gateway/        Provider 适配与脱敏投影
src/store/          共享 Store 与 SQLite / MySQL / PostgreSQL 适配
src/identity/       成员与管理员身份
tests/              路由、Gateway 合同、服务与恢复场景
openapi.json        由路由声明生成，供文档站同步
```

## 验证

```bash
pnpm --filter @openagentpack/kit-server typecheck
pnpm --filter @openagentpack/kit-server test
pnpm gen:openapi          # 改了路由后重新生成 openapi.json
```

真实 Cloud 验证默认跳过，使用 `KIT_LIVE=1` 与 `.env` 中的测试凭据显式开启；测试资源
使用唯一前缀并在结束后清理。

## 相关文档

- [服务端不变量与闸门](./AGENTS.md)
- [接口与 op 对照表](../../docs/interfaces.md)
- [SSE 帧、重连与错误模型](../../docs/protocol.md)
- [进程与分层](../../docs/architecture.md)
- [验收矩阵](../../docs/validation.md)
