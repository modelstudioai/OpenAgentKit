# 员工站点与 Electron 发布

配套部署桌面桥 v2 的壳和员工页面，普通 Web 仍支持独立部署。桌面与浏览器可以加载同一套 HTML、JS 和 CSS。桌面登录与网页复用员工接口，独立的 Electron 分区保存 Cookie。本阶段无需新增数据库迁移。

## 站点入口

将客户入口（例如 `https://kit.example.com/`）指向员工页面，同源 `/api/` 指向 Kit Server。保留原有 Web 和 Console 的公开地址、登录回调与可信来源。若原 Web 跨域访问 API，可为桌面另配同源网关。生产桌面始终使用入口的 Origin，忽略 `?api=` 和远程配置中的跨源 API 地址。

- **Server 托管**。在解压后的发行包目录运行 `KIT_WEB_ROOT="$PWD/sites/web" node server/dist/bin.js`，另按配置说明注入数据库、身份源和运行环境。用 HTTPS 网关透传 Host，禁用 API 缓冲。留空时仅提供 API，入口文件缺失时显式启用会导致启动失败。
- **网关托管**。直接部署 `sites/web`，将站点根目录指向该目录。下面是 Nginx 的 server 块示例片段。配置证书、上传限额和日志脱敏后使用。不要把授权回调的查询串或请求头写入访问日志。

```nginx
root /srv/kit/sites/web;
index index.html;
add_header Referrer-Policy no-referrer always;
add_header X-Content-Type-Options nosniff always;
location ~ ^/(api(/|$)|healthz$|openapi\.json$) {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 1h;
}
location ~ (^|/)\. { return 404; }
location ~* \.map$ { return 404; }
location ~ ^/(assets|brand)/ { try_files $uri =404; }
location = /index.html {
    expires -1;
    try_files /index.html =404;
}
location / {
    try_files $uri @employee;
}
location @employee {
    if ($request_method !~ ^(GET|HEAD)$) { return 404; }
    if ($uri ~ "\\.[^/]+$") { return 404; }
    if ($http_accept !~* "text/html") { return 404; }
    if ($http_sec_fetch_mode !~ "^(navigate|)$") { return 404; }
    rewrite ^ /index.html last;
}
```

普通 Web 首次接入无需桌面配置。使用反向代理时为每个实际站点配置 `KIT_CORS_ORIGINS`。仅将可信员工资源放在该站点。用户上传物、管理后台和第三方登录页使用隔离来源。

## 静态资源与回退

默认同站点托管。需使用独立 CDN 时先构建依赖，再运行 `pnpm --filter web build --base=https://cdn.example.com/kit/v1/`。仅发布构建后的公共资源，不上传 source map、任何配置文件或个性化响应。CDN 只允许静态读取，模块及字体需要 CORS，站点 CSP 明确列出资源域名。为 CDN 使用独立域和无凭据请求。若网关从 CDN 获取入口，固定请求该版本的 index.html，清除查询参数、Cookie、Authorization 和客户端请求头，页面 URL 仍为员工站点。禁止把 SSO 回调重定向到 CDN。

按版本上传 JS、CSS、字体与图片，验证动态分片和缓存后切换 HTML。保留上一版带哈希的分片直到旧客户端缓存过期。回退时先切回兼容的 HTML，保留两版分片。核对深链刷新、上传下载、SSE 首帧及重连。独立发布工作流 `.github/workflows/web-site.yml` 构建并扫描 Web 产物。

## 桌面发布和登录交接

生产在仓库根 `.env.production` 配置 `KIT_DESKTOP_SERVER_URL=https://kit.example.com`。文件不存在时用同名环境变量。GitHub stable 和 channel 使用仓库变量。地址为空、协议不是 HTTPS、含凭据、查询或片段，均停止构建。变更站点地址需要重发安装包。开发运行 `pnpm start:dev server web desktop`，默认使用 Vite 同源代理。

1. `pnpm build:desktop` 编译主进程、沙箱 preload 和离线重试页。发布工作流不下载业务 Web。macOS 执行 `pnpm --filter desktop exec electron-builder --mac --x64 --arm64 --publish never`，Windows 执行 `pnpm --filter desktop exec electron-builder --win --x64 --publish never`。Mac 按工作流处理安装盘快捷方式。归档两份 dmg、一份 exe 和 SHA256SUMS，注明未签名、壳版本、页面版本、入口和提交。
2. 站点顶层主框架完成 v2 握手。站点不可用、证书错误或页面未能在 30 秒内握手时显示本地错误页。主窗读取 `/api/kit/auth/me`。已登录时直接恢复，未登录时按配置展示企业按钮和密码表单。密码就地提交并回读身份。
3. 点击企业按钮后，`kit:login` 打开一个共享站点分区、相对主窗居中的模态子窗，直接发起 Public PKCE、Confidential 或 PAR。子窗只处理企业认证。首次登录需要选择时，服务端签发临时 HttpOnly Cookie。子窗通过 `kit:onboarding` 交接交易标识、有效期、可选的原会话公开标识后销毁。企业身份资料不经桌面桥。主窗与 Web 共用欢迎弹窗，选择「直接进入」立即创建独立无密码成员，或验证已有账号并关联。右上角 × 和 Esc 均可取消。提交成功后由主窗回读身份。关闭密码且允许自助入驻时自动创建无密码成员。企业认证禁止内嵌时停止桌面登录，用户可自行访问原 Web。沿用原有 Keycloak 回调和 Web Origins，新增入口时登记新站点的精确根路径回调与源。
4. 已绑定、自动入驻或从「账号与安全」主动关联成功时，服务端直接设置会话 Cookie。登录窗回读身份，通过 `kit:complete` 提交公开标识。主窗独立回读并通过 `kit:confirm` 核对事务、成员和会话。完成后关闭登录窗并挂载工作区。取消、超时、旧事务和身份不符不得进入工作区。两个窗口只共享浏览器会话，IPC 不传密码、Cookie、授权码或令牌。
5. 通过主窗的「本地工具」选择工作区。主进程按需启动随包发布的 `out/main/local-worker.cjs`，断开、主窗导航或退出时回收。登录页和预览页没有此接口。桌面无需 CLI 或监听端口。按[本地工具说明](./local-tools.md)配置专用 Agent，并用测试目录核验读文件、写入确认、终端、MCP 和 Skill。旧版桌面需升级才能使用此能力。
6. 会话过期时主窗显示模态验证界面，旧会话请求与 SSE 终止。原成员重新登录后继续当前工作，退出或验证为其他成员时，卸载旧界面并返回首页登录表单。

注册扩展后，主窗使用 Web 同一份员工登录列表。默认先恢复再等待点击，显式声明自动登录时仅首次确认未登录后尝试一次。取消、超时和失败可手动重试，退出后不循环。新桥 v2 用 supportsLoginSources 协商，原桥仅使用兼容项。主进程按站点返回的 ID、签发方、客户端、授权端点核对首跳，回执与首次入驻沿用同一 ID。使用 `node apps/web/e2e/desktop-login.mjs extension --browser` 在回环模拟扩展、桌面与三个网页，也可追加 `--automatic`。测试模块不会进入默认服务。

桌面主进程在打开企业登录窗前，从固定站点直接读取公开的 `/api/config`，不携带凭据、不跟随重定向，超时 10 秒。
核对员工端已启用、签发方与客户端一致。身份源与站点须不同源。认证页在首次跳转前登记一次 state，PAR 也在回站握手时核对。
首跳必须进入已配置的授权地址。交易中可继续访问外部 HTTPS MFA 页面，外站没有桌面桥。回站核对回调、交易和窗口，再由原有 Web 与 Server 验证身份。
旧页面沿用桥 v2，未登记 state 的旧 PAR 仍由 Web 和 Server 校验。建议配套升级页面和壳。

开发验收在完成 Server、Web 和桌面构建后，分别执行 `node apps/web/e2e/desktop-login.mjs public` 与
`node apps/web/e2e/desktop-login.mjs par`。两者使用临时分区和回环模拟认证服务，可追加 `--browser` 使用已安装的 Chrome 验证普通网页。
密码、退出和断网恢复用 `node apps/web/e2e/desktop-shell.mjs`。

等待站点加载、输入密码或企业认证跳转时，可点击登录子窗右上角的「×」或按 Esc 取消登录。按 F6 可在认证页和关闭按钮间切换。读屏器会将该按钮读作「取消登录」，按回车或空格即可激活。取消、关闭子窗或等待 10 分钟超时后，主窗可重新发起登录。若本次登录由会话过期触发，取消后工作区保持锁定。该入口随桌面壳更新，无需修改 Keycloak 页面或普通 Web。

仅已登录且可见的主窗在恢复焦点时复核会话。企业认证启动或退出时，主窗在该站点的本地存储中写入一个待确认标记，不含身份和凭据。主窗收到回执后最多等待 30 秒回读身份。中途取消、断网或超时后，即使服务端已写入 Cookie，刷新或重启也需显式登录。成功进入工作区后清除标记。普通 Web 不读取此标记。

升级时同步替换 Server、员工页面和桌面壳。旧桥缺少首次登录移交和主动关联方法，不能用于这两条新路径。主动关联须先登录原账号，完成后核对仍是原成员。取消时原成员继续使用当前会话。

## Skydive 实时协作（Apple Silicon Mac）

1. 配套部署 Kit Server、员工 Web 站点和桌面壳。Mac 构建机需要 Xcode 命令行工具和 Node 头文件。默认从 Node 安装目录取头文件，也可设置 `NODE_INCLUDE_DIR`。Mac 构建固定使用 `-arch arm64` 编译桌面输入模块。编译和 Apple Silicon 应用打包后均校验实际架构，模块缺失或架构不符时停止打包。从仓库根使用 `pnpm build:desktop`，生产入口仍由 `KIT_DESKTOP_SERVER_URL` 提供。
2. 在使用百炼 SDK 的服务端配置独立的 `KIT_SKYDIVE_API_KEY` 和 `KIT_SKYDIVE_VISION_MODEL`。视觉模型须支持图片、Chat Completions 与 `enable_thinking`。可选 `KIT_SKYDIVE_REALTIME_MODEL` 默认为 `qwen3.5-omni-flash-realtime`。当前连接北京地域，语音优先采用 `BAILIAN_WORKSPACE_ID` 指向的业务空间。未配置时模型入口关闭。模型调用由独立凭据计费，不进入 MA 的用量统计，部署时单独配置预算。
3. 在已有会话中点「Skydive · 实时协作」，也可用 ⌘⇧Space 打开。没有当前会话时先选助手，创建会话后自动展开协作面板。语音与屏幕共享分开开启。仅共享时也会低频发送画面，不申请麦克风。关闭所选窗口会结束共享并撤回该目标的自动执行权限，已开启的语音仍可继续。选定画面和语音发给模型服务，避免共享敏感内容。首次使用需根据系统提示允许麦克风、屏幕录制和辅助功能。
4. 可输入桌面目标或用语音指挥。手动、语音、MA 委派的桌面任务统一由 Mac 主进程确认，默认每个任务确认一次。会话自动执行仅适用于当前共享目标，更换目标、切换会话、断开委派、断线或结束后重新授权。取消远程任务继续使用本机工具单次确认。单窗口操作会核实选定窗口的可见性和焦点，跨应用任务请选整屏。运行时点击面板或悬浮条的「我来接管」，也可用语音接管。面板显示 ⌘⇧Esc 时可按此快捷键接管。快捷键被占用时请使用按钮。普通移动、点击、滚动及键盘输入不会自动接管。需要自己操作时请先接管。点击「交给 Agent」或说「继续」恢复。桌面任务框按 Enter 可发起、调整或回答，中文输入法选词不提交。输入框与决策画面不一致、焦点无法核实或目标超出共享范围时暂停，并向面板和 MA 返回原因。等待澄清时须回答问题并确认，任务受阻且已结束时需重新发起。手动折叠面板后，进度更新不会自动展开。目标和调整指令最多 3,000 字符，超限时不执行并保留草稿。任务状态变化时可手动恢复最近的未提交内容。语音控制若跨越目标切换或再次接管，需要重新发出指令。如果按下按钮后任务已暂停，松开不会把操作权交还。再次接管后，须在更新后的按钮上重新操作。单窗任务中最小化已核实的窗口会暂停操作，恢复原窗口后点击「交给 Agent」可继续原任务。窗口身份无法核实时需重新选窗。若语音响应无法对齐或音频积压，收起面板后仍会提示重新开启语音。共享画面可独立保持。停止共享时关闭画面采集，结束协作同时关闭麦克风。已委派的云端工作可在原会话查看和停止。
5. 如需远程 MA 主动委派，使用已发布[本机工具入口](local-tools.md)的 Agent，在桌面面板点「允许助手委派」。此连接与文件、终端的授权分开，需先断开其他本机工作区。内置工具通过 `kit_local_catalog` 与 `kit_local_call` 提供任务、邀请、状态查询和取消。邀请等待用户主动开启语音。长任务先回传状态，后续只按对应任务标识查询，不能将受理当完成。已创建任务但辅助功能未就绪时，MA 可以按返回的任务标识查询失败状态和原因。已结束任务的摘要最多保留 10 分钟，限最近 16 条。停止当前对话不会取消其他轮次或其他线程的桌面任务。请配套升级桌面壳和体验页。旧版本无法按原轮定位已回执的任务时，请在桌面面板取消或断开委派。停止单个任务保留其他任务摘要和当前绑定。断开委派也会撤销自动执行权限，旧确认弹窗不能恢复该权限。断开委派、切换目标或结束协作会清空这些摘要。委派失效后返回的选窗结果不会开启共享。

### 验收方式

先执行 `pnpm --filter desktop test` 运行宿主合同和固定版本的上游测试。真实模型与键鼠验收使用无敏感数据的测试窗口。确认关麦仍有低频画面且不触发工具，关闭窗口后不再续期，切换界面语言不会结束协作。核对单窗遮挡、焦点变化、两块显示器缩放、键鼠操作不中断、按钮和快捷键接管、快捷键被占用时的提示、恢复后不重复输入或提交、长文本期间切换控件时的保护性暂停、结束后不再传输帧，以及后台分析时仍能用语音交互。离线模拟不代表真实云端通过。

## 验证

运行 `pnpm test:scripts`、`pnpm --filter desktop test`，依次构建 SDK、Server、Web 和桌面壳后，在已准备 Electron 运行时的本机运行 `node apps/web/e2e/desktop-shell.mjs`。无参数用例使用独立用户目录及临时本地 Kit，验证主窗密码、重启、失效锁屏、同人恢复草稿及换人和退出隔离。以下三种企业用例覆盖模态窗、输入框获焦时 Esc、取消重开、移交主窗、直接进入或关联、补设账号密码、Cookie 交接和重启。Public 另验证首屏加载中取消和超时，Confidential 验证键盘操作与回读断网后的重新登录，PAR 验证过期时取消仍锁屏、同人登录后恢复草稿。还需单独核对客户 HTTPS 和企业身份源、三种安装包、独立浏览器并发、版本回退、资源和流。

在测试机把 `KIT_KEYCLOAK_HOME`、`KIT_KEYCLOAK_JAVA_HOME` 指向解压的 Keycloak 和 Java 运行时。以下命令会在私有临时目录创建独立 Realm 和用户，测试结束后删除。请使用干净的测试发行包。测试不连接客户身份源。

```sh
node apps/web/e2e/desktop-shell.mjs public
node apps/web/e2e/desktop-shell.mjs confidential
node apps/web/e2e/desktop-shell.mjs par
pnpm --filter web exec playwright test -c playwright.desktop-host.config.ts
```

如登录窗显示站点错误，先核对证书、公开入口、回调和桌面桥握手版本，再重试。若企业要求在外部浏览器完成身份验证，桌面端保持拒绝。不要放宽证书、回调或任意跳转限制。
