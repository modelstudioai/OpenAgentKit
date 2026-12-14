# 统一登录的部署与交付手册

客户只部署一套介质，入口为 `node auth-upgrade.mjs`，要求 Node.js ≥24.11 和 tar。A 仅离线保存原配置的 047 基线，B 是可持续运行的 048 兼容应用，C 是 049 清理应用。常规启动和账号命令不会把历史库升级到 049。**未完成旧客户端和管理脚本切换时，保留 B 的整个 runtime。** 不混跑不同阶段的节点，不让旧节点连接已清理的库。

## 维护窗口操作

在受控目录解包，核对外部交付的压缩包摘要，进入解包目录后执行下列命令。对每个实例独立操作。正式升级前先在新目录的恢复副本完整演练一遍。

```bash
shasum -a 256 -c SHA256SUMS
node auth-upgrade.mjs prepare
node auth-upgrade.mjs check
node auth-upgrade.mjs dry-run
```

- `prepare` 验证内层摘要并展开三个 runtime，使用完整解包目录，不把客户配置放进介质。已完成的同版目录可复用。解包中断请换新目录。保留 A/B/C 下的 SQL、OpenAPI、SDK 和 release.json 作为版本证据。
- 在检查前从受管环境注入原实例配置，包括绝对路径 KIT_DATA_DIR、KIT_DB_DRIVER 和外部库的 KIT_DATABASE_URL。明确设置 KIT_SSO_ENABLED，纯密码部署为 false。工具不读取项目环境文件。check 只读检查登记、资源计数、历史主体、绑定、管理员和存量双组指纹。dry-run 另外解析各阶段的有效配置，不写业务库，但配置解析可创建空数据目录。它不能预测锁等待或替代副本试升。
- 关闭入口、后台任务、所有其他节点并确认无在途事务，保留独立的备份与恢复验证证据。设置 KIT_MAINTENANCE_ID 为维护单号、KIT_WRITES_STOPPED=true、KIT_MAINTENANCE_DIR 为所有升级节点共享的绝对目录。工具用独占目录防并发，停写声明由运维核实。异常退出留锁时核实进程、数据库锁、DDL 进度及备份后才能人工处理锁目录。无共享文件系统时只允许在唯一维护主机运行。
- SQLite 预建权限 0700 的绝对目录 KIT_BACKUP_DIR。每次变更前工具在线备份数据库，复制到独立文件，验证完整性、外键和关键统计。外部库由 DBA 先按下文备份并恢复到不同库，KIT_RESTORE_URL 通过机密通道指向同方言的只读恢复副本。每个写入阶段重新备份，工具对照版本和业务统计，不代替内容校验。文件目录、密钥、配置和旧包另存。空库无历史数据，务必再次核实目标。
- 使用 MySQL 8.4 的 InnoDB 一致性导出或存储快照，包含触发器、事件、例程和迁移进度。PostgreSQL 使用一致性快照或 pg_dump 自定义格式并用 pg_restore 恢复到新库，保留角色、扩展及 schema 搜索路径。认证使用受保护的客户端配置，禁止命令行传密码。恢复后对照表结构、行数、主键集合、密码哈希与绑定摘要、文件索引和审计范围，保留恢复耗时。仅统计相同不能证明备份相同。

```bash
node auth-upgrade.mjs backup
node auth-upgrade.mjs compat --original-config
node auth-upgrade.mjs check
```

046 和已有 047 必须使用历史有效配置，并由运维核实后提供 --original-config。A 按部署原有 issuer、Client、audience、双组和管理回调计算指纹，幂等写入并复核。047 已有记录不可覆盖。B 迁移并检查 048，按当前身份和版本处理历史绑定和会话。已有 048 仅做兼容核验。空库执行 compat 建到 048，按下节初始化管理员。已有 049 不回退。缺基线的 unreviewed、双组漂移、遗留绑定异常或二开差异必须先排查。预检发现不支持的版本请由客户按原版本路线升级到 046。

部署 B/runtime/server 和 B/runtime/sites 的 Web、Console、文档站，二开客户端使用同批 sdk.tgz 与 openapi.json。启动命令为 `node B/runtime/server/dist/bin.js`，按部署方式配置站点根目录、网关与 KIT_WEB_ROOT。验证管理员与员工登录、退出、恢复、401 处理、SSE 和多标签页。切换前刷新 CDN 的 HTML、配置和服务工作线程，保留带哈希的旧静态资源到缓存失效，并更新 Electron 站点壳。核实离线客户端升级周期及接口日志。C 发布采用相同目录结构整批切换。

## 身份与历史归属

仅使用静态令牌的客户需先指定真实负责人，开启 KIT_ADMIN_PASSWORD_LOGIN_ENABLED，离线执行 init。旧令牌指纹不能证明个人身份。管理员通过企业准入可自动建号，两端 Cookie、回调和授权独立。管理员没有自助注册，员工注册不会获得管理权限。禁用企业登录前先验证备用管理账号实际可登录。

- 全局目录、模版、组、限额和配置原样保留。员工的会话、用量、附件和权限仍按原 member_id。姓名、邮箱、首次登录顺序不作为迁移证据。
- 核实旧主体和目标管理员 ID，准备 UTF-8 JSON 数组。每行字段为 legacy_subject、admin_id、verified 和 shared。仅 verified 为 true 且 shared 为 false 的唯一映射可提交。使用明确的本地数据库配置、同一实例的 KIT_API_BASE 和独立的 KIT_MACHINE_TOKEN。恢复单节点管理入口，保持其余写入暂停，先预览，再由获授权的同一操作员逐项核实并输入提示的映射。
- `node auth-upgrade.mjs plan "$MAPPING"` 预览，`node auth-upgrade.mjs apply "$MAPPING"` 重新计划并交互确认，之后执行 check。已完成的相同映射跳过，冲突停止。未核实、重复、共享和无映射主体保留原数据，核对 pending 和退出码 2。待处理清单须由客户逐项签收，禁止将其默认分配给首管。结果不明时核对 kit_admin_legacy_subjects 的操作人、时间、目标及审计截止 ID，逐项核查已完成结果，禁止自动重发。
- 仅转移符合条件的草稿与终态操作。活动批次冲突、清理中、未决发布或预览后范围变化均拒绝。审计仍以原主体记录，接收人只获得规定范围和截止点内的历史读取权限。检查 admin_debug 会话及文件的 subject_id、目的和总数，保留原权限，不随草稿转移。需访问时单独审批并在原权限下导出或重新上传。文件正文、Provider 数据与密钥不迁移。

## 批准清理

仅在 048 复核全部依赖后执行。停用旧脚本并以机器身份验证替代调用，不携带 Cookie、Origin 或员工会话头。清除 ADMIN_TOKEN 和 KIT_ADMIN_TOKENS 的环境文件、平台注入、容器和 CI 配置，等待人员 Kit Bearer 过期。保留 Keycloak 换票、服务账号及 Provider 凭据。外部应用、视图、触发器、报表、ETL、缓存及离线端均不得再读写 auth_type 或依赖旧会话协议。自定义数据库先在副本消除依赖，预检只能识别可见的部分对象。标准客户同样须核对活跃管理员、密码或企业准入、双组及恢复路径。

批准记录是 UTF-8 JSON 对象。from 为数字 48，to 为数字 49，offline 为当前维护单号，pending 为 check 输出的原顺序数组。以下字段必须分别填写可追溯的非空证据编号，不能填入密码、令牌或申请正文。backup 和 restore 为本批备份和恢复，admins 为实测可登录管理员，scripts 为机器凭据切换，clients 为旧客户端与接口退出，groups 为准入复核，dependencies 为二开依赖检查，ownership 为遗留主体逐项处置，approval 为当次审批。审批真实性由操作者和复核人负责。

```bash
node auth-upgrade.mjs cleanup "$REVIEW_FILE" --approve=048-to-049
node auth-upgrade.mjs check
```

缺少批准、存量令牌、活动人员 Bearer 或不满足依赖时保留兼容应用。已经开始 DDL 后如有异常必须先核对登记和物理结构，不能假定仍可启动 B。清理成功后启用 C/runtime。C 拒绝静态管理员凭据，网页登录、恢复及业务会话使用 X-Kit-Session: cookie，企业 access token 仅供换票和准入。此时以 has_password、oidc_bound 判断凭据。

## 操作前

- 逐实例核实数据库、API 对外地址、员工和管理站点来源、旧回调、有效 Client 类型、两条完整组路径、存量管理员范围及脚本调用主体。凭据通过机密管理系统注入，审计材料只记来源和脱敏指纹。
- 核实 [桌面部署](desktop-deployment.md)。员工 Web 与 Electron 顶层页面都来自客户的 Kit 站点。脚本和样式可按构建配置从 CDN 加载。登录使用隔离的内置窗口，员工页面与登录窗共享同一站点分区。登录不经过系统浏览器或本机 Node 服务。预留进程只向经授权的桌面能力开放受限接口。
- 维护窗口前对整库做一致性备份，包括迁移登记、会话、凭据、授权、审计和操作确认。另存文件目录、版本包与原配置。在隔离库恢复一次并记录耗时。共享数据库只设一个升级节点，暂停其余读写和后台任务。
- 每批先在准确起始版本执行 precheck.sql，存档脱敏结果。无起始版本的空库只跑 postcheck.sql。统计缺口、未认领的旧主体、未完成迁移不得被新首管自动接收。

## 首管与账号维护

仅由获得数据库运维权限并完成当次身份验证的人员执行。仓库命令固定选定 development 或 production，沿用该模式的项目配置、环境文件和数据库路径。示例假设受保护的单行口令文件由部署系统挂载，文件不进入版本库。口令长度 8 到 32 个非空格 ASCII 字符，至少一个大小写字母、数字和特殊字符，不能包含用户名。

```bash
node scripts/kit/accounts.mjs development init kit-owner < "$PASSWORD_FILE"
```

独立发行包使用下列命令。先在环境中明确设置正确的数据库和数据目录，按需要逐条选择。init、reset 从标准输入读取口令。命令不接受明文口令参数。reset 也用于给已有企业账号第一次设密，账号 ID 须从已核实的目录或登录身份取得。

```bash
node auth-upgrade.mjs init kit-owner < "$PASSWORD_FILE"
node auth-upgrade.mjs reset "$ACCOUNT_ID" --confirm="$ACCOUNT_ID" < "$PASSWORD_FILE"
node auth-upgrade.mjs disable "$ACCOUNT_ID" --confirm="$ACCOUNT_ID"
node auth-upgrade.mjs enable "$ACCOUNT_ID" --confirm="$ACCOUNT_ID"
```

已有管理员时 init 拒绝覆盖。重置和状态变更提升授权版本并使该账号所有旧会话失效。重新启用后须重新登录。停用管理员要求存在另一名密码可用的本地管理员。为只用企业登录的部署办理紧急恢复时，先隔离外部入口，在维护窗口内确认可用的替代管理员和开关。无可靠身份映射的账号应暂停并单独核对。

企业绑定只按 issuer、sub 和账号类型定位。员工通过准入、未绑定且允许自助入驻时，密码开启则可验证原账号并关联，或「直接进入」创建无法合并的无密码独立账号。选择前退出或取消不会建号。关闭员工密码时自动创建无密码成员。管理员通过准入后自动建号，重试复用绑定。邮箱和用户名相同不会自动合并。管理员解除员工企业绑定需要五分钟内建立的交互会话，且员工必须有另一种可用凭据。解绑保留撤权记录，只撤销该绑定代次。无密码员工需先受控设密，或用停用操作阻止全部访问。

## 员工首次登录增量交付

从已部署统一 Cookie 会话的 B 版升级本增量，沿用原成员、绑定、会话、审计和登录交易表，无新增 DDL 或数据回填。更早的数据库仍按下文 A、B 步骤执行。现有 Keycloak 客户端、回调与分组配置可沿用。员工直接进入无需新增 Keycloak 属性映射。内部名不作为可用登录名展示。

1. 备份数据库和配置，记录前一版产物。先升级 Server 以支持 `enter`，再配套更新 SDK、员工站点和 Electron 壳并清理页面缓存。旧版桌面壳的首登交接依赖企业资料，新版交接仅传递交易信息，混用可能导致首次登录失败。旧客户端的 `bind` 与显式带密码的 `create` 请求保留兼容，`skip` 仍被拒绝。未完成的企业登录请取消后重新发起。
2. 在隔离账号上验证重名不合并、取消不建号、直接进入后再次企业登录复用同一成员。补设账号密码或关联后核对两种登录的成员 ID 相同。关闭员工密码后验证已绑定直登、受限身份拒绝和允许自助入驻时自动建号。重新开启后，在「账号与安全」设密或改密，核对旧会话失效。主动关联已占用身份应拒绝，原成员和数据不变。
3. 回退时整套恢复匹配版本，清理旧缓存并要求重新登录。保留期间新建成员和凭据，核对回退版原有首次登录策略是否符合部署要求。若需还原数据，用升级前备份另库核对期间写入后再切换。

## 员工自助注册增量交付

本次增量复用成员、会话和审计表，无新增 SQL，无 Keycloak 更改。先升级服务端，配套更新 SDK 和员工站点。Electron 复用站点，无需更新桌面桥。旧服务未声明注册时隐藏入口。

1. 默认关闭。只有确认允许访客创建本地员工账号后才开启 `KIT_MEMBER_REGISTRATION_ENABLED=true`，同时保持 `KIT_MEMBER_PASSWORD_LOGIN_ENABLED=true`。注册不验证企业身份或分组，不赋予管理员、组或单独的智能体授权。对外提供时在网关限制注册流量。
2. 重启服务并刷新，核对 `GET /api/config` 返回 `login.member.registration=true`。Web、H5、Electron 主窗在登录卡片切换注册，手动返回不建号，成功后预填用户名，再输入密码登录。原有账号请直接登录，企业成员可在「账号与安全」为原成员设置账号密码。重复注册不会合并账号。
3. 关闭任一开关并重启后验证入口消失，原注册请求返回 403。关闭注册保留已创建的账号、会话和凭据。若误开放，核对 `members.register` 审计记录并按需停用相关成员。

## 配置与验收

| 配置 | 行为 |
| --- | --- |
| KIT_MEMBER_PASSWORD_LOGIN_ENABLED 和 KIT_ADMIN_PASSWORD_LOGIN_ENABLED | 默认分别开启。关闭后拒绝新的密码登录，已有密码会话按原期限运行。关闭员工密码时还拒绝首次验密关联、主动关联、设密和改密，保留已有凭据。 |
| KIT_SSO_ENABLED | 默认为 true。设为 false 关闭企业登录。生产切换前必须验证管理恢复路径，并核对无密码用户。 |
| KIT_OIDC_ADMIN_REDIRECT_URI | 默认不启用管理企业登录。填写独立的 Console 精确回调，保留员工回调。仅当企业登录也开启才生效。 |
| KIT_OIDC_USER_GROUP 和 KIT_OIDC_ADMIN_GROUP | 各自为空或未设置即不检查该端组。配置后要求 access token 的 groups 数组精确包含完整路径。两条路径非空时必须不同。 |
| KIT_CORS_ORIGINS | 登记浏览器实际来源。优先将 HTML 与 API 放在相同 HTTPS 站点。不依赖浏览器放开第三方 Cookie。 |
| KIT_MACHINE_TOKENS | 仅在服务端配置。格式为 机器ID:随机密钥，多项用逗号分隔。ID 以小写字母开头，长 2 到 63，只用小写字母、数字、点、下划线和连字符。每项使用独立随机生成的 32 字节以上 base64url 无填充密钥。 |

**管理回调已启用且管理员组为空时，全体能通过该 Client 认证的企业账号均可获得管理员权限。** 上线前按客户逐一核对。密码登录完全不检查组。组织要求企业强制准入时应关闭该端密码登录。新策略只在登录时检查分组，无持续移组撤权。旧双组例外见 A。

复用原有 Public 或 Confidential Client。Public 用 PKCE，浏览器访问令牌端点时登记实际 Web Origins。Confidential 密钥与 PAR 在 Server。新增站点回调在 Keycloak 登记精确地址。员工站点回调不变时桌面不新增本地 IP 回调，CDN 资源地址不作为回调。配置组时检查 mapper 将完整路径写入 access token。未启用组检查的端不需要新增 mapper。

## 维护者复现交付

从包含本手册的 B 分支完整历史即可复现。无需其他分支、标签、旧工作树或 Git 备份包。浅克隆须先补齐该分支历史。使用仓库指定的 Node.js 和 pnpm，在干净检出根目录执行下列命令。三个阶段固定到具体提交，打包工具使用当前检出。每个阶段的 release.json 记录完整 revision，构建时间和归档摘要会变化。

```bash
set -e
pnpm install --frozen-lockfile
mkdir -p .scratch
ROOT=$(mktemp -d "$PWD/.scratch/auth-build.XXXXXX")
A_SRC="$ROOT/A"
B_SRC="$ROOT/B"
C_SRC="$ROOT/C"
DEST="$ROOT/auth-delivery"
checkout_stage() {
  git merge-base --is-ancestor "$2" HEAD
  git worktree add --detach "$1" "$2"
}
checkout_stage "$A_SRC" 2bfed7df619dcc6c75fb85c1c320f3355942445c
checkout_stage "$B_SRC" ee2209d8f90ae74a064c3b8c91809c6bb9c6d7c6
checkout_stage "$C_SRC" 615e1b8021bb1314b9038f96837ec17a2a3eb72d
for src in "$A_SRC" "$B_SRC" "$C_SRC"; do
  (cd "$src" && pnpm install --frozen-lockfile && pnpm build:release &&
    pnpm --filter @openagentpack/kit-server db:render)
done
node scripts/kit/auth-bundle.mjs "$DEST" "$A_SRC" "$B_SRC" "$C_SRC"
(cd "$ROOT" && shasum -a 256 auth-delivery.tgz > auth-delivery.tgz.sha256)
node "$DEST/auth-upgrade.mjs" prepare
node scripts/kit/auth-rehearsal.mjs "$DEST"
```

分发 DEST.tgz 及独立校验和。只分发 prepare 前生成的归档，禁止混入演练数据或配置。各阶段 sqlite、mysql、postgres 子目录的 precheck.sql 与 postcheck.sql 用于复核，delta-review.sql 仅作审阅，累计 SQL 不可重放。SQL 不会捕获配置基线。

## 各阶段核对清单

1. 在各批次独立、干净的源码检出中运行 pnpm gate、三库测试及 pnpm build:release。将原始压缩包复制到交付目录的相应批次子目录，命名为 kit-release.tgz。运行下列命令核验归档和 SQL。核验工具可以来自 B 或后续工程目录。SOURCE 指向构建这一批的检出，DEST 指向交付根目录。
2. A 只扩表，保留旧登录。以原配置启动一次，形成 kit_auth_baseline 部署记录。旧 Confidential 双组使用 legacy_dual，保留员工无组例外、管理组复核和旧回调。保留管理 API 与服务账号权限。核对记录后再进 B。跳过 A 产生 unreviewed 时停止升级，退回升级前备份重新执行。仅有结构而未按原配置启动不算完成 A。
3. B 在停写状态回填账号版本、可信绑定与管理员归属。SQLite 重建成员表，需预留临时空间。MySQL 每个 DDL 独立提交，按实际 CHECK 名定位并记录进度。PostgreSQL 事务内修改约束。记录实际耗时与锁等待。重启相同版本复核幂等。禁止交错运行旧节点和已启用新状态的节点。检查员工账号 ID 和资源不变，不明会话一律重登。
4. 启动 B 后验证首管、各端密码开关、企业准入、首次建号及同浏览器双端隔离。检查 /api/config 的 login、员工 /api/kit/auth/me 和管理 /api/admin/identity。登录后刷新、前台活动、换号、旧标签、退出和 SSE 均须复验。按客户端预热、内部租户、试点客户、分批放量顺序观察。
5. 旧主体迁移在成员管理中预览，核对旧指纹和目标账号。脚本通过 POST /api/admin/legacy-ownership/plan 提交 legacy_subject 和 admin_id。老双组可沿用 keycloak_sub。交互可省略目标，使用当前已验证主体。核实草稿、终态操作和审计范围后，由同一人显式确认并向 /apply 提交同样参数、plan_id 和 confirm_token。范围变化需重新预览。调试会话等未列在预览中的资源单独核对，不能默认转移。
6. 自动化脚本和管理 SDK 以独立服务身份发送 Authorization Bearer，不带 Cookie、浏览器来源或会话头。服务身份具有管理权限，按用途隔离。轮换时同一 ID 新旧密钥短时并存，先验新再撤旧，主体保持不变。目录脚本从 KIT_MACHINE_TOKEN 读单条密钥。Provider 凭据、Keycloak 服务账号不变。旧静态管理令牌和人员 Bearer 仅在兼容期保留，Console 对新服务使用 Cookie。
7. 确认无旧读写后才能在隔离副本演练 C。记录旧缓存和离线客户端的最长更新周期，确认没有旧读写、静态令牌和人员 Bearer，另行批准实际清理。每个阶段都需用该阶段的包、备份、脚本和恢复点。未批准时不得将 C 连接历史库执行清理。

```bash
node scripts/kit/auth-delivery.mjs "$BATCH" "$SOURCE" "$DEST/$BATCH/kit-release.tgz" "$DEST"
(cd "$DEST/$BATCH" && shasum -a 256 -c SHA256SUMS)
```

生成的 delta-review.sql 只用于评审。每种方言有两份发行 SQL、只读前后检查和一份增量稿。实际应用由对应 Server 的迁移器执行，包括 SQLite 外键处理、元数据核对、约束名解析和迁移登记。任何版本不符、缺件或校验失败都需停止。

## 失败恢复与签收

遇到登录范围扩大、无法恢复管理、账号映射冲突、凭据丢失、旧会话复活、未解释的资源变更或校验失败时停止流量。先保存现场和审计，在副本重放定位。中断时由同版本迁移器核对后续跑，不清除进度。禁止在新库上直接启动不认识新版本的旧服务。

- 未放量时恢复该批次写入前的完整备份、对应应用、文件和原配置，在副本启动并执行同口径核对后再切换。所有批次均无通用的原地降级 SQL。
- 已放量后先停写并导出增量。以新库为准保留新增账号、归属、停用和永久撤权、已用确认及审计。旧版本无法表示这些状态时，保持流量关闭，修复并向前迁移。C 回 B 必须在隔离库按真实密码有无重建兼容字段，保留账号 ID、授权版本和绑定代次，再以 B 读取核实。不能仅用过期快照恢复访问。
- 记录租户、时间、操作者、复核人、来源与目标版本、包 SHA-256、方言及版本、备份恢复时间、迁移耗时和锁等待、前后统计、差异解释、首管与两端验收、旧请求数量、续期和断流、观察窗口、放行或停止决定。无测试证据的组合标为待验。客户签收前至少覆盖高峰、重启及续期窗口。
