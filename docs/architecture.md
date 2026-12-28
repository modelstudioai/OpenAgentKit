# 架构

## 进程与形态

| 形态 | 产物 | 运行时 | 说明 |
| --- | --- | --- | --- |
| `apps/server` | Node ESM | Node ≥ 24.11.0 | NestJS 与 Express，异步 `createApp(config)` 提供数据面和控制面 |
| `apps/web` | 纯静态 CSR | 浏览器 | 体验页，支持 Web / H5 |
| `apps/web-vue` | 纯静态 CSR | 浏览器 | 体验页 Vue 3 平行实现；先做参考实现，暂不进发布产物 |
| `apps/console` | 纯静态 CSR | 浏览器 | 管理端 |
| `apps/storybook` | Next.js 静态导出（`out/`） | 构建使用仓库 Node 版本，部署为静态托管 | Fumadocs 文档站与组件预览 |
| `packages/device-server` | 按需装配的任务调度包 | Node ≥ 24.11.0 | 单目录调度、设备授权、配对、队列、开工和回执。通过受信宿主接口复核会话 |
| `packages/device-sdk` | 独立宿主的版本化 ESM 包 | Node ≥ 24.11.0 | 委派声明、候选投影、路由与渠道合同、成员客户端和无内置驱动的出站 Worker。受限 Codex 示例独立构建 |
| `apps/desktop` | Electron 45 安装包 | Electron 自带的 Node 24 | 只套用户端。打 Release 时从仓库根 `.env.production` 编译服务器地址；GitHub 上改读仓库变量 |
| `packages/local-tools` | Node ESM 和同机 CLI | Node ≥ 24.11.0 | 同机 CLI 和桌面子进程共用当前会话授权的文件、终端、MCP 和 Skill 运行时 |

体验页采用 CSR，构建产物可独立静态部署。Web 与桌面复用员工站点，可由网关或 `KIT_WEB_ROOT` 托管。
桌面独立发布。`KIT_DESKTOP_SERVER_URL` 为固定 HTTPS 员工入口，同源 `/api/` 经网关或 Server 提供。
桌面安装包包含窗口、受限 preload、工具执行子进程和离线错误页。安装包为 Windows x64 exe、Mac Intel dmg 和 Mac M 系列 dmg。
服务端和体验页已在跑时，用 `pnpm dev:desktop` 只开窗口。
macOS 上这条命令会先补齐缺失的 Electron 二进制，再给没有签名的开发用 Electron 做临时 ad-hoc 签名，否则系统会立刻杀掉窗口。
密码登录和错误反馈在主窗口内完成。员工选择企业登录后，主窗打开共享站点分区的模态子窗，完成 Keycloak 或 PAR 认证。已签发会话时两窗分别回读身份，主进程核对公开标识后恢复工作区。需要选择账号时先销毁子窗，由主窗接续一次性交易，完成后回读身份。过期时中断旧请求并遮盖工作区，同一成员重新验证后继续，退出或更换成员时清空旧工作区和路由。
认证页铺满登录子窗。右上角的「×」由桌面壳的独立视图提供，页面跳转期间也可操作。主进程校验认证视图的发送者、顶层来源和当前事务。关闭按钮与身份源页面均无桌面桥，身份源页面不注入脚本。取消只结束本次交接和子窗，过期的工作区继续锁定。仅普通外链可交给系统浏览器。预览使用受限沙箱。具体规则见[桌面部署](./desktop-deployment.md)。
一起启动用 `pnpm start:dev server web desktop`。根目录 `pnpm build` 不编译桌面壳，编译桌面壳用
`pnpm build:desktop`。决定见 ADR-0033。

员工启用[本地工具](./local-tools.md)后，React 和 Vue 的宿主适配器为 SDK 的会话控制器提供同一组操作。
桌面主进程校验站点和窗口身份，用原生选择器获取授权目录，只有 `local-worker.ts` 在子进程加载 Node 运行时。
浏览器以一次性连接码直连同机 CLI。CLI 不持有 Kit 登录或云凭据。两条路径都由当前页面使用员工 API
获取待办和回填结果。Kit Server 不直接请求执行器。基础工具由独立 Function 直接调用，扩展仍按清单发现。
开启本地工具并选择目录后，七项文件与终端能力一起启用，MCP、Skill 另选。绑定、执行审批和本轮写入保护仍各自生效。
启用、调整和断开只改变本机授权，均不写入远端工具配置。
详见 [ADR-0039](./adr/0039-session-local-tools.md)。

可选的[后台设备领单](./device-workers.md)独立于页内工具。员工管理配对和任务，设备用配对令牌主动发起
HTTPS 请求。百炼 MA 在独立执行会话中提出 `run_local_agent`。Kit Server 的 `service/staff/` 复核
员工、配对范围与 Provider 原始待办，`packages/device-server` 的独立 SQLite 侧库负责定向领单、租约、开工许可和回执。
Worker 只在设备私有目录持久化配对凭据、执行记录和待交结果。状态归属见 [ADR-0040](./adr/0040-device-worker.md)。

| 边界 | 职责 |
| --- | --- |
| [设备 SDK](../packages/device-sdk/README.md) | 根入口生成 Function 和候选，`/routing` 与 `/channel` 定义宿主合同。受信 Node 宿主用 `/client` 管理成员会话及设备，设备进程用 `/worker` 领单并显式注入 `drivers` |
| [设备调度包](../packages/device-server/README.md) | `openDeviceServer` 管调度生命周期和侧库。Kit 注入 `KitDispatchHost` 核验成员、额度、原待办和回填。配对、审批与设备令牌的服务端校验独立于路由策略 |
| Kit Server | 通过 `createDeviceHost(app, { owner, workspace })` 暴露已绑定成员与工作空间的授权、提交、受理回查、预览和取消。无路由策略时首次任务须能确定本人唯一设备，采用该设备默认执行器。续接锁定同会话已回填的原目标 |
| 接力等业务宿主 | 通过 `createApp` 注入路由策略，解析设备别名和续接约束。接力侧 `connectDeviceChannel(host, binding, adapter, policy, { file })` 负责渠道身份、触发词、接手、外发审批及独立送达账本。策略只能缩小授权范围 |

渠道任务由宿主的渠道策略一次性提取正文和专属执行器。服务端用 `channel: true` 标记已经核验的输入，
后续路由不能再次剥离前缀或自行补指定执行器。员工 HTTP 提交接口不接受这个内部标记。
普通页面、渲染进程和通用数据 SDK 不加载设备成员客户端或 Worker。设备管理入口由宿主提供，
Kit 前端公开配置不暴露设备开关。Kit 的设备队列不保存渠道正文、联系人白名单或发送凭据。

Kit 管设备队列和 MA 调用回填，业务宿主管渠道送达。线上 MA 是否提供原生自托管队列、动态会话工具及长时间离线等待，
需分别核实。不能从 Kit 的 Worker 运行结果推断这些平台能力已经开放。

本地 `pnpm start:dev` 由 `scripts/start.mjs` 提供首次配置引导。`.env.development` 与旧 `.env` 都不存在时，
选择 Mock 或真实百炼，或者采用项目配置指定的具体网关，生成 32 字节随机管理员令牌，并从 `.env.example` 创建权限为 `0600` 的
`.env.development`。`.env.example` 只作模板，启动时不读取。API Key 输入隐藏回显，凭据和管理员令牌不写启动日志。
已有 `.env.development`，或仅有旧 `.env` 时，不进入引导、不轮换令牌。若存在旧 `.env`，且
`.env.development` 或 `.env.production` 缺失，启动前把 `.env` 的原始字节复制到缺失文件；已存在的模式文件不覆盖，
也不删除 `.env`。复制完成后，开发和生产分别从 `.env.development` 与 `.env.production` 取环境值。
引导取消时不会创建 `.env.development`，独占创建防止并发覆盖。Mock 与真实百炼的默认数据目录分别是
`.scratch/local-demo/data` 与 `.data`。配置完成后接续 `scripts/dev.mjs`。`pnpm start:dev` 默认启动
server、web、console。可显式指定目标，例如 `pnpm start:dev server web-vue` 或 `pnpm start:dev storybook`。
开发编排在启动应用前构建其工作区依赖。
`pnpm start` 进入同一个 `scripts/start.mjs`，由 `KIT_ENV=production` 走生产分支：不引导，要求
`.env.production` 已经存在，不从旧 `.env` 复制。构建 `@openagentpack/kit-server` 后运行该包的生产入口。
不启动 Vite、源码 watch 或本地 Keycloak。生产启动不接受开发目标参数。
仓库根默认提供 `kit.config.ts`，根开发命令在文件缺失时独占创建默认版本，已有文件直接复用。
Node 启动器读取其默认导出，按字段合并 `defaults` 和当前环境段，
再用既有规则解析的环境变量覆盖。旧模式文件优先于项目配置，内置的网关、登录、数据库和端口默认值继续适用。
配置加载在开发入口准备 Keycloak 之前完成，合并结果也用于 Server 配置和 Vite 开发代理。

启动器用 `node:util.parseEnv` 解析当前模式文件。`pnpm start:dev` 使用 development，`pnpm start`
使用 production。这两条 start 命令在根 `package.json` 用 cross-env 写入 `KIT_ENV`。直接运行
`scripts/start.mjs` 且未设置 `KIT_ENV` 时退出。`pnpm dev:desktop` 和服务端包级开发脚本在显式设置的 `KIT_ENV` 不是
development 时退出。其他值在启动前失败。文件选择不看 `NODE_ENV`。非空值覆盖 shell 同名变量。
`BAILIAN_BASE_URL` 与 `BAILIAN_WORKSPACE_ID` 中一项已配置地址时，另一项的显式空值也覆盖 shell。
相对 `KIT_DATA_DIR` 与 `KIT_EVAL_WORKSPACES` 只相对仓库根解析一次，绝对路径使用 `path.isAbsolute` 判断。
未设置 `KIT_DATA_DIR` 时使用仓库根 `.data`。合并结果只传给子进程。旧 `.env` 的一次性复制只发生在开发命令，
复制先写同目录临时文件再链接到目标名。直接运行 `node apps/server/dist/bin.js` 或包级 `start` 同样固定为
production，不复制旧文件，也不跟随壳层 `KIT_ENV`。合并结果传给 `loadConfig`，不写回 `process.env`。
只有入口位于该仓库 `apps/server/` 时才读取项目配置和模式文件；放在 checkout 其他目录的发行包只使用平台环境。
`KIT_ENV_FILE=off` 或父进程已装入环境时不再读取。遗留静态令牌非空即拒绝启动。
开发启动若发现升级前包目录中的 `kit.sqlite` 与本次打开的目录不同，打印两处路径，不搬动数据库。生产启动不提示。

员工登录页的本地注册由服务端 `KIT_MEMBER_REGISTRATION_ENABLED` 显式开放，默认关闭，依赖员工密码登录。登录卡片切换注册时不切换路由或启动企业认证。服务端在同一事务中写入本地员工与注册审计，注册成功后仍需验密登录。管理员和员工自助建号复用成员目录的唯一性检查，注册不允许指定角色或关联企业身份。

员工端默认同时提供 Kit 成员密码和企业登录。`KIT_SSO_ENABLED=false` 时，开发入口直接启动 Kit Server，
生产入口也可省略 Realm 配置。启用企业登录时，macOS 和 Linux 的开发入口可在未配置外部 issuer 时启动本地 Keycloak。
发行包按需下载和校验，Realm 和客户端就绪后再启动 Kit Server。连接参数作为环境变量传给
开发服务，详细默认值见[服务端 README](../apps/server/README.md#开发时联动启动)。

## 分层与依赖方向

```text
apps/server ──► @openagentpack/sdk（上游主入口，仅服务端 runtime import）
     └───────► @openagentkit/sdk/protocol 与 SDK 功能数据入口
apps/web / apps/console / apps/web-vue / packages/chat-ui / packages/chat-ui-vue
     ├───────► @openagentkit/sdk/<功能>/hooks 与 @openagentkit/sdk/providers/kit/react
     │                    └──────► SDK 功能数据入口
     ├───────► @openagentkit/sdk/hooks（屏幕判断）
     └───────► SDK 功能数据入口与 @openagentkit/sdk/protocol
```

`apps/web-vue` 与 `packages/chat-ui-vue` 使用对称的 Vue 入口：
`@openagentkit/sdk/<功能>/hooks-vue` 与 `@openagentkit/sdk/providers/kit/vue`。
Vue 适配只管理订阅与生命周期，业务请求、SSE 与快照仍由同一份 SDK 数据层执行；
两套 UI 包互不 import，只共享生成镜像与 `apps/web` 的产品文案。

自定义宿主注入的能力由体验页本地适配，不经过 SDK：
`apps/web/src/lib/host.ts` 读取 `window.__OPENAGENTPACK_KIT_BRIDGE__`，缺失时回退浏览器实现。

- `sdk/protocol`：同构契约（事件、SSE 帧、错误码、API schema、Skill token 与共享 DTO），
  只通过 `/protocol` 子入口导出；对上游 SDK 只允许 `import type` 与浏览器安全的
  `./session-events` 子路径。确认令牌与 Identity 属于 server-only 实现，留在 `apps/server`。
- `sdk`：源码与公开入口按功能组织（ADR-0026）。`chat`、`sessions`、`files`、`agents`、
  `usage`、`auth` 的 hooks 就近放在各功能的 `hooks/`。通用 `hooks/` 复用订阅、生命周期、
  查询工具和屏幕判断，公开 `/hooks` 只导出 `useIsMobile`；Kit Context 归
  `providers/kit/react/`，公开 `/providers/kit/react` 只导出 `KitProvider`、`useKitClient`、
  `useKitContext`。React 仅允许位于上述八个目录，不保留顶层 `react/`、SDK 根聚合入口或旧
  `adapters/react` 入口。`sdk-hooks-boundary` 将通用 hooks 的仓库内依赖限制为自身、
  `state.ts`、`protocol/` 与 `internal/`，禁止带入 KitClient、Context 或业务模块；
  `sdk-kit-react-boundary` 将 Kit React 接入的仓库内依赖限制为 Kit 自身，不得引入其他
  Provider 或功能流程。生命周期、订阅、查询与 Kit Client 解析工具保持内部使用。
- 数据处理继续遵守 Stream → Request → Provider → Chat：`@openagentkit/sdk/stream` 负责
  字节解码和原始 SSE 分帧；`@openagentkit/sdk/request` 负责 HTTP；Provider 定义后端接口、事件合同
  与消息转换策略；Chat 持有快照和消息，并负责连接、重连、发送、停止与审批。
  纯消息转换独立在 `messages/`；`@openagentkit/sdk/providers/bailian` 提供原始百炼 SSE 接入，
  仅使用上游 SDK 的浏览器安全 `session-events` 子路径。数据入口**禁 React、禁 Node-only API**。
- 组件调用流程按功能归入 `sessions`、`files`、`chat/composer` 与 `usage`，复用已有
  Request、Chat 和 `state.ts`，React hooks 只管理订阅与生命周期。
  `createKitClient({ request, operations })` 不构造默认 transport、不添加协议头；未配置能力拒绝调用，
  `supports(operation)` 用于隐藏入口。Web 仅在 `backend.ts` / `chat-backend.ts` 填写示例协议。
  ArtifactHost 是注入接口，实际开窗、文件选择、保存和 object URL 仍在 Web 本地 host。
- Console 的 `src/lib/admin/` 管理固定控制面请求、成员用量与 Operation 观察/恢复；
  查询与提交状态复用 `@openagentkit/sdk/state`，协议帧读取复用 `@openagentkit/sdk/providers/kit`。
  SDK 不提供 `/admin` 子入口，协议 DTO 仍在 `/protocol`，管理业务归属见 ADR-0025。
- `chat-ui`：视觉组件，只依赖 SDK 功能 hooks、消息类型与共享协议，**禁依赖 server**。
- 公共 `Layout` 统一桌面侧栏、移动抽屉、页头与内容区。`sidebar` 插槽接收关闭动作与
  关闭按钮；`header` 插槽接收移动菜单入口。布局只处理视觉与交互，不持有路由、认证、
  请求或会话生命周期。`SessionSidebar` 只渲染会话目录区（智能体分组、最近、搜索与行内
  操作），不提供整页与移动抽屉编排，因此 `Layout` 以 Radix Dialog 组合抽屉能力，
  复用现有 theme token。
- 体验页的 `features/layout/experience-layout.tsx` 使用 `Layout` 组合广场、用量与聊天：
  侧栏 rail（品牌、新建入口、`SessionSidebar` 会话目录、导航与账号）由调用方组装成
  一个 aside 放入 `sidebar` 插槽，桌面与移动抽屉共用同一内容，同一时刻只挂载一份；
  Radix Dialog 管理模态焦点、Escape 与返回焦点。调用方把受控
  会话确认弹窗传给 `Layout.dialogs`，抽屉打开时弹窗进入其焦点范围，跨断点仍可见，
  plan → 显式确认流程继续由业务持有。
- 体验页经 KitClient 读取本人会话关联的全部智能体，展开分组时才带 `agent_slug` 查询前 10 条，
  向下滚动到该组尾部追加下一页。服务端在分页前过滤归档，游标绑定身份与筛选，不依赖上架目录
  或 Provider 事件查询。各组与全局「最近」分别缓存，单组失败不影响其他组或最近列表。
- SDK `sessions/session-pages.ts` 共用十条分页、取消、异常游标检查、按会话 ID 去重和失败重试；
  公开 `useSessionDirectory` 绑定各组和最近，`useSessionSearch` 使用同一分页逻辑。
  会话的点击来源也由 Shell 的 `useSessionDirectory` 持有，侧栏重挂载时保留「最近」或智能体
  分组的选中位置，避免切换页面、移动抽屉重开及跨断点时回退到其他分区。
  缓存留在 Shell，折叠再展开、切换会话和移动抽屉关闭后保留已加载页；目录变更与当前执行状态
  收敛后按各分区已加载的范围刷新，整段成功后再替换列表与游标。服务端为受理的回合保存
  `clientMessageId/event_ids` 等
  操作证据，由完整事件账本和 pending turn 共同投影运行态：旧 idle 不得结束尚未完成的回合，
  只有匹配本轮的终态证据才清除 pending turn。发送受理后回取摘要；目录里仍有非当前会话处于
  running，或当前会话的实时相位已收敛但摘要仍是 running 时，侧栏轮询并只把最新摘要合并回
  已加载行，不重置分页。轮询按目标会话去重，命中后停止继续翻页，摘要未变化时不发布新快照。
  选中行的实时相位只做视图覆盖，不回写目录；共享泵在订阅者离开后
  继续跟踪 running 回合到真实终态。分页失败保留原游标和列表，仅明确重试后继续。
  `SessionPageList` 复用公共 SessionList，通过共享滚动区中各列表的组尾位置触发加载，
  同时提供加载更多按钮。工作区每个列表超过 40 条时按可视范围渲染，保留选中、编辑和交互行。
  折叠结束后卸载列表。最近会话隐藏已在展开分组显示的重复行，保留最近分区选中或编辑的行。
  搜索或深链进入未加载的会话时，体验页用可读且匹配当前路由的详情临时补齐选中行，不改变分页。
  搜索经 `/api/kit/sessions?q=` 覆盖全部未归档会话索引，结果按 Agent
  分组展示并独立分页，不依赖分组展开或已加载页。
  新聊天页最近使用直接消费按活动序排列的智能体目录，不依赖会话加载进度或展示不完整总数。
  显式完整读取目录的 SDK 调用仍由 SDK 的 `sessionDirectory` 负责，侧栏不调用此方法。
- 聊天页使用 `AgentHeader` 的 `compact` / `leading` 插槽，将移动菜单与连接状态合入同一
  固定高度页头；名称保留原生选择器，右侧以 `StatusIndicator` 的 `badge` 变体展示状态，
  长名称与错误文本在各自区域内收缩。新建会话统一从侧栏进入。公共组件默认样式保持兼容，业务图标判定继续复用
  `isIconImageSource`。页面只保留布局、导航、组件绑定和纯 UI 状态；附件、额度等调用流程由公开 SDK 编排。
- 消息区通过 `Chat` → `MessageList` → `Message` 的 `workspace` 变体复用公共组件，
  按 `--kit-chat-width` 居中限制阅读宽度；用户保留右侧气泡，助手正文使用无外框布局。
  输入与审批内容对齐到同一阅读列，宽表格在独立可聚焦区域内横向滚动。
  消息内容在列表自身纵向滚动，稳定消息／分片身份、流式跟随和会话切换行为不变。
  长对话的正文按实测行高分窗，回合锚点栏独立按可见刻度分窗。每个锚点沿用起始用户消息 ID，
  键盘定位和跳转使用原始回合序号。
- 工作区 `Chat` 将 `variant` 传给默认 `Sender`，采用上方编辑区、下方操作栏；`prefix` 在左、
  `suffix` 在右，`header` 附件仍在同一输入边框内。自定义 sender 由调用方显式选择该变体。
  默认 `Sender` 保留原有同行布局及提交、停止、草稿、输入法和禁用合同。审批卡
  位于主消息流末尾，审批状态由卡片展示，输入区不重复提示。按批次、调用和请求事件区分审批，
  切换请求时隔离参数展开状态与错误提示。提交失败或结果不明时先刷新核对，不自动重发决定。
  消息留白放在滚动内容层，附件面板
  和长草稿也独立限制高度，防止短视口下挤出操作栏。
- `Chat` 的可选 `multiAgent` props 经 `MessageList` 在主消息流的派发位置呈现子 Agent
  卡片：数据与动作来自 `useChat().multiAgent`，chat-ui 不请求网络。展开卡片按需加载只读
  历史，分页或重试不清空已有结果；主输入持续挂载，草稿和附件不受卡片开合影响。
  资源面板的 `SubAgentPanel` 按名称归并派发任务，通过弹窗读取同一份线程历史。
  主审批与停止仍由主会话编排，旧 `threads` 消息分组与 SDK 线程选择接口保持兼容。
- 体验页资源面板的分区共享滚动区，无数据的分区不占位。有产物时紧随智能体信息。大量产物只渲染可视区、缓冲行和键盘
  焦点附近的行。页面持有分区折叠偏好，关闭面板释放内容节点。React 与 Vue 共用产物清单的
  取数与合并逻辑，回合执行中按面板和页面可见性调节轮询，重新可见或回合结束时主动补取。
  事件投影仍可独立显示，首次读取清单失败时可重试，切换会话释放旧请求。
- `Layout` 默认通过 `fitViewport=true` 适配移动浏览器的可视视口：只向自己的根容器写入
  当前可用高度，软键盘出现时限制布局；浏览器缩放不触发此收缩。缺少 VisualViewport 时
  使用窗口高度及 CSS 视口兜底。其他宿主可传 `fitViewport={false}` 自行管理高度；其他
  chat-ui 组件只消费容器样式，不独立监听可视视口。
- 正文排版复用 `Markdown` 的语义标签与冻结 token，代码围栏继续交给 `CodeHighlighter`，
  工具栏和局部滚动内容分别布局；行号不进入复制内容。标题、列表、引用、链接、行内代码及
  亮暗语法高亮由 chat-ui 统一呈现，sanitize 与模块级 Mermaid renderer 保持原有边界。
- 执行过程复用 `ReasoningBlock` 与 `ToolCallCard`。默认 `processDisplay="detailed"`，运行中的组和流式末组展开，
  思考正文可读，工具步骤显示动词与对象预览。正文到达后已结束的组收起，消息结束后默认收起所有组。
  员工端侧栏用户菜单的「执行过程」可选 `compact`，在当前客户端按服务地址和成员保存。每段连续思考与工具
  默认显示一行进度或详情入口，保留已知来源、待确认、失败和中断提示，手动展开后可查看耗时和原步骤。
  工具失败且流式末组仍在等待后续步骤时同时保留进度和失败提示。简洁模式下摘要和步骤按同一分片 ID
  展示等待状态。SDK 核对云端审批的原始线程和调用身份，应用匹配本机执行及授权状态。
  无法唯一匹配的审批只在独立卡片展示。工具终态覆盖等待状态。未结束时优先提示执行结果未知、回填待核对、
  审批结果不明等异常，再显示待回答、等待确认、拒绝、暂停或提交进度，最后才展示正在执行的动作。
  只有工作目录或授权变化显示「已暂停」。审批提交或拒绝不代表文件已被修改。
  切换模式重设执行组的开合，不重建会话。审批卡与澄清表单独立展示，参数与结果分区展示。
  原生折叠状态依附稳定分片，同一生命周期阶段的累计快照保留手动选择；正文、工具与文件
  保留交错顺序。工具审批独立可见，允许与拒绝一步直提，冻结参数在卡上完整可查。
- 欢迎态复用 `EmptyState` 与 `Prompts` 整体居中，推荐问题按可用宽度排列；加载态使用
  `EmptyState loading`，错误态复用 `ErrorState`。广场、个人用量和成员登录共用主题卡片、
  控件与焦点样式，仍由原有 hooks 和页面编排持有数据、路由及认证状态。
- 员工端在 `apps/web/index.html` 的根节点通过 `data-kit-appearance="bailian"` 选择百炼视觉
  基础（颜色迁移自 console 的 antd-theme.ts 百炼 token，几何 token 沿用冻结默认）；亮暗色板、
  语义字号、实色表面、选中／焦点、状态色和圆角／阴影统一定义在 `chat-ui/theme.css`。管理端与
  默认组件预览不启用该属性，保留原有色板；Portal 与移动抽屉继承页面根节点主题。
- `server`：使用 Kit SDK 的共享协议与允许的数据能力；上游 `@openagentpack/sdk` 的
  Provider 运行时访问集中在 gateway，不反向依赖 React 或应用 UI。
- UI 组件栈边界：antd 仅限 `apps/console`（ADR-0015），其余 app 与全部 packages 禁止；
  对话链路组件（消费 SessionEvent/消息分片/会话状态）在所有端一律 `kit-chat-ui`。
- 由 `.dependency-cruiser.cjs` 强制，规则名与包级 `AGENTS.md` 一一对应。

Skill 是开发期内容，不加入上述运行时分层。人工源与生成脚本位于 `scripts/skills/`，
最终 Skill 生成到 `assets/skills/`。脚本读取 Kit 公开 TypeScript 类型与导出，生成中文
API 参考和文档站示例。这些示例只引用公开包入口，按文档编译用途排除孤立入口检查，
不放宽实际运行时代码的依赖边界。Skill 不执行网络接入，不取代 `ChatProvider`、hooks
或 SDK 的实现。

### SDK 数据四层职责

Stream 源码位于 `packages/sdk/src/stream/`，与 HTTP 的 `request/` 目录并列；
分别从 `@openagentkit/sdk/stream` 与 `@openagentkit/sdk/request` 导入。Request 复用 Stream，Stream 不反向依赖
Request；沿用下表中的职责与原有实现。

| 层 | 输入与输出 | 边界 |
| --- | --- | --- |
| Stream | `ReadableStream<Uint8Array>` → `AsyncGenerator<RawSseMessage>` | 解码、分帧、取消、释放 reader；不请求网络、不解析 JSON |
| Request | 路径、RequestInit → Response、JSON 或原始 SSE 帧 | URL、动态身份头、fetch、HTTP 错误；默认无重试、无超时、无 Kit 协议头 |
| Provider | 后端响应 → SDK `SessionEvent`；事件 → `ChatMessage` 的转换策略 | 管理一次连接及就绪/历史；提供无跨会话状态的 `transformMessage` |
| Chat | Provider 与事件快照 → `SessionSnapshot` 和会话动作 | 持有 ledger 与消息；调用 Provider 转换、维护乐观消息、重连、发送/停止/审批 |

`createTransport` 是现有 Kit 协议传输入口，组合 Request 与 Kit 帧消费，保留协议头和
45 秒有效帧超时。`KitClient` 是 Kit Server 的业务 API 门面，仍支持目录、会话与文件。
`createChatController` 从 `@openagentkit/sdk/chat` 提供，`useChat` 从 `@openagentkit/sdk/chat/hooks` 提供；
React hooks 只管理订阅与组件生命周期。
标准事件后端通过公开 `createSessionEventChatProvider` 配置 Request、订阅请求及四个业务操作，
可选配置线程查询；JSON 包装和路径归调用方。它复用现有标准事件控制帧处理，不加载原始 SDK 转换器。
Web 的 `lib/chat-backend.ts` 是实际运行的示例配置，明确填写 Kit Server 的路径、版本头及
响应映射；页面通过 `useChat({ sessionId, provider })` 接入，文档和自建后端使用同一公开工厂。
登录 Controller 的 `createChatProvider(request)` 为本次身份创建 Provider，Request 复用固定
应用令牌及取消边界。HTTP/SSE 鉴权失效清除本次身份，退出使旧 Provider 和 Client 一起失效。
会话目录、文件、广场和限额继续作为示例应用的独立业务接口，通过公开 Client/hooks 接入并记录在文档中。
原始 Provider 必需 RequestClient 和六项 `buildRequest` / `mapResponse` 配置；
构造和转换保留业务后端定制能力，网络请求统一经 Request 执行，见 ADR-0008。
线程查询为两项可选操作；`createBailianThreadOperations` 预置百炼标准 REST 路径与响应，
自建后端可保留标准 API，也可覆盖路径和包装转换。线程页使用独立 SDK normalizer，
不改变活动 SSE 的增量状态。Chat 独立保存补充历史与查询代次，只影响子线程消息，
不修改主会话的 cursor、phase、审批与乐观消息；Session reset 会使补充历史失效。
内部依赖由 `sdk-stream-boundary`、`sdk-request-boundary`、`sdk-provider-boundary`
限制，禁止低层反向引用 Provider 或 Chat。
`sdk-state-boundary` 限制通用状态只依赖协议；`apps-sdk-public-entries` 限制应用只消费 SDK
公开入口。SDK 数据层与 React 适配层均禁止反向依赖 Console。
`streamProtocolFrames` 公开复用既有帧读取，只消费注入的 Request 与路径，不配置管理业务或身份。
`sdk-message-transform-boundary` 限制 `messages/` 仅依赖协议与自身的纯展示逻辑，
不反向依赖 Chat，也不引入 Request、Stream 或后端 Provider。Provider 定义转换规则、Chat
执行重建并保存结果的边界见 ADR-0009。
`sessions/load-directory.ts` 是 Client 可复用的独立读取叶子，不能引用 Client 或会话工作流；
Provider 不能经功能聚合入口间接载入高层流程，Chat 核心不能反向引用 Composer。
功能入口隔离规则禁止通用功能引入原始百炼转换器；只有显式使用
`@openagentkit/sdk/providers/bailian` 时才加载 SDK 的浏览器转换依赖。默认消息转换同样受此隔离约束。

## UI 主题与确认交互

组件准入及已有例外以 ADR-0015 的现行约定为准。主题和样式各有明确的应用或包级所有者：

| 范围 | 主题与样式归属 | 边界 |
| --- | --- | --- |
| chat-ui / Web | `packages/chat-ui/src/theme.css`；应用入口声明扫描源 | 冻结组件视觉与动效 token，业务布局用 Tailwind，不在组件新增设计常量 |
| Console 管理控件 | `apps/console/src/lib/antd-theme.ts` | 经 ConfigProvider 使用当前集中定制，页面不散落 antd token 或内部样式覆盖 |
| Console 全局适配 | `apps/console/src/styles.css` | 维护全局浮层修正、antd 变量镜像及应用内 kit token 适配；不让组件库反向依赖 antd |
| 文档站 | `apps/storybook/app/globals.css` 的 `--kd-*` | 站点视觉独立，不重定义组件库 `--kit-*` token |

Console 新页面布局沿用 Tailwind，已有 `*.module.less` 随页面渐进维护；共享皮肤修正不散落到页面。
SDK、组件库和其他应用不引用 Console 主题或样式，组件库主题与 antd 配置保持包级独立。

服务端的计划与一次性令牌合同不因 UI 组件选型改变。某项更新是否需要服务端 Plan，
以接口 op 为准；UI 确认本身不创造新的后端操作：

| 操作 | 确认界面 | 展示与执行要求 |
| --- | --- | --- |
| Web 会话归档/删除 | kit-chat-ui AlertDialog | 展示计划影响，用户显式确认后提交有效令牌 |
| Console 资源发布 | antd Modal 或既有 AlertDialog | 展示 SDK 差异后确认，携带有效计划与令牌 |
| Console 模版编辑/历史应用 | 既有模态确认 | 确认立即生效的影响，通过 `base_version` 更新并追加版本，不执行 SDK apply |
| Console 限额调整 | antd Modal | 展示本地配置差异并确认，按既有限额更新接口提交，不新增 Plan/令牌字段 |
| Console 模版上/下架 | 单次模态确认 | 说明目标与影响，后台准备只读计划；计划有效且用户点击确认后执行 |
| Console 模版删除 | 单次模态确认 | 正文按接口合同固定为确认提示；不展示 diff，但计划、主体/目标绑定及令牌检查不豁免 |

Console 模态确认保留焦点约束、显式动作与关闭后的焦点恢复。重新准备计划后不能自动提交；
上述展示例外不授权绕过服务端闸门，也不适用于其他资源删除或远端写入。
本页拥有的临时调试 Session 清理沿用已授权的生命周期与删除计划，不扩大为通用自动确认。
精确接口和恢复语义分别见 `interfaces.md` 与 `protocol.md`。

## 管理端页面路由与静态部署

管理端以 Browser History API（`pushState` / `replaceState` / `popstate`）实现路径路由；
应用仍是静态 CSR，不需要服务端渲染。URL 决定页面与资源定位，认证只拦截内容，不丢弃原路径。
根路径 `/` 无路由定位参数时显示模版列表并保留原路径、宿主参数和锚点，显式进入列表使用 `/templates`。
带路由定位参数的根路径、旧权限页 `/agent-access`、旧上架目录 `/catalog`、旧导入预设包页 `/preset-packs/import`、旧评测页 `/eval`、
旧工作台 `/project` 及其子页面和无法识别的路径规范化到 `/templates`。旧评测链接中的 `workspace` 和 `run` 参数会清除。
旧 `agent` 定位参数会清除，旧工作台不再渲染或请求项目数据；智能体资产父菜单同样进入模版列表。
管理端不提供独立上架目录页面；上下架与展示配置维护由模版管理承载，底层 Catalog 数据与接口保留。
员工权限从智能体列表的行操作打开。无当前模版关联的目录条目可在同页展开并配置权限。
成员管理直接展示成员列表，不提供用户组界面；旧 `/groups` 及其子路径规范化到 `/members`，保留 `?api=` 等宿主参数。
已有用户组、成员关系和控制面 API 保留，页面不再发起用户组查询或写入。

| 页面 | 路径 |
| --- | --- |
| 创建智能体、智能体管理 | `/templates/new`、`/templates` |
| 模版详情、编辑、详情调试 | `/templates/:id`、`/templates/:id/edit`、`/templates/:id/debug` |
| 日志、用量汇总 | `/operations`、`/usage` |
| 成员列表、创建、用量详情 | `/members`、`/members/new`、`/members/:id/usage` |

创建页初始只展示创建方式选择，不挂载配置表单与资源草稿。「导入现有配置」打开既有「导入预设包」抽屉，成功后挂载回填表单，取消或失败保留选择页；「从零开始创建」挂载原有空白表单。
从零创建的表单不显示页头导入入口，导入回填后的表单页头仍提供「导入预设包」抽屉。单选远端 Agent 后，通过 `/api/admin/preset-packs/agents/:agentId/resources`
查询 Provider 可见的全部关联会话。Gateway 使用 SDK 公开 `listSessionSummaries` 的 `agent_id/page`
过滤和分页，按会话 ID 去重，再以最多 4 个会话并发合并 `getSession` 的环境/密钥库/创建资源与
`listRemoteSessionResources` 的全部当前挂载页。只返回元数据和资源引用，不查询事件、不落库；
同会话引用按资源身份、挂载路径和权限去重，不同权限保留给导入冲突校验。
资源分页失败保留此前已读取的全部页及会话配置，并设置 `complete=false`，会话列表失败不交付截断结果。
此入口只服务预设包发现，不恢复通用会话运营；客户端经既有 `useAdminQuery` 管理取消与迟到响应。
页面将结果按资源类型分组，同类型按底层资源 ID 跨会话去重，合并挂载路径、权限与来源；
每组独立分页，不展示会话列表或会话 ID。接口继续保留会话粒度以支撑发现与部分失败标记。
资源列表通过点击整行或聚焦后 Enter/空格打开配置详情，才调用现有只读接口；详情加载成功后才可确认选择，不提供「查看配置」操作、checkbox 或全选。
已选行使用 antd success 绿色 Tag，并在选择状态列提供取消入口，取消不触发详情；加载、提交及详情打开期间禁止激活资源行。
选择状态按类型约束：环境确认后替换旧环境，文件/记忆库/密钥库最多多选 10/8/10 个；复用创建页既有数量常量，分组展示规则，达到上限只禁止新增选择、不禁止查看。
环境、记忆库、密钥库复用既有安全配置合同及展示组件，文件只读取上传文件目录元数据；选择状态和查询生命周期由 console 管理。
记忆条目只在用户查看详情时读取并展示，不进入预设包或模版引用配置；不读取文件正文、会话事件或密钥值。
条目快照无法完整读取时，重新通过未归档记忆库目录核验身份，展示原库名称及条目未完整读取提示，允许确认复用引用并提供重试；
元数据不可读或库已不可用仍禁止选择，不将读取失败伪装成空条目。
创建页抽屉使用 `PresetPackSelection`，通过 `useRemoteAgents` 查询完整远端智能体列表，
支持名称/ID 搜索、分页单选与资源多选，不依赖 Kit 已保存目录。
「导入」经 `presetPacks.preview` 重新核验所选资源、固定版本与元数据，只返回白名单配置，不写预设包或模版。
创建方式选择与表单页头的抽屉直接回填当前创建页，不提供侧栏独立页面或 Shell 跨页载荷。
已有配置或未发布资源时先确认替换，再以独立资源草稿回填；展示名称、分类和文案在当前页面内保留。
同一智能体及资源组合也可重导入，未确认或失败不改变原表单，批次清理沿用既有流程。
新导入不向 URL/history.state 写入配置或保存 ID，刷新回到创建方式选择页。历史已保存记录及 `?preset=<id>` 兼容读取并直接展示回填表单，
当前导入入口不调用 create/list/get 保存目录接口。后续调试、保存和发布继续沿用原有流程与确认闸门。

基础配置的远端 Agent 详情复用上述只读发现接口，查看详情时预读，检测期间「确认选择」显示加载状态。
点击智能体详情的「确认选择」后传递有效预读结果，选择抽屉关闭即提示是否使用关联资源，不再等待第二次查询；
未确认或取消详情不弹提示、不更改表单。提示确定并关闭后再打开资源多选抽屉；初始快照、页头导入和本地未发布 Agent 不触发自动检测。
查询与资源多选共用一次发现结果，仍经 `presetPacks.preview` 核验所选身份和挂载信息。
资源选择组件通过可选操作区与反馈区容器，将「使用所选资源」及提交失败提示挂载到 Drawer footer，使用按钮与取消按钮并列，错误位于按钮上方；选择、校验及提交状态仍留在同一组件，滚动不影响操作与失败反馈的可见性。
关联结果仅合并到当前页面的运行时草稿，不重建基础配置或展示配置；同身份保留已有编辑，环境单选，
合并后超量或文件路径冲突整体拒绝。无资源不提示，失败或空的部分结果可重试/取消；卸载取消在途查询与提交。

「日志」页 `/operations` 使用 `admin.audit.list` 展示当前管理身份的操作审计，按时间倒序分页，不提供刷新按钮。
服务端从认证上下文取得主体，在查询和总数统计前过滤；管理员与审计员均只能读取本人记录，客户端不能指定其他主体。
列表展示时间、操作类型与对象，不展示操作人；智能体新建、编辑、删除、上下架使用操作时的脱敏名称快照，
删除对象后仍可查看。旧日志缺少名称时显示目标 ID；加载失败提供重试，不显示为空记录。
审计写入、列表和总数共用智能体操作白名单，仅保留新建、编辑、删除、上架和下架，包含旧目录接口的对应操作。
资源草稿/发布过程、成员/组、限额、登录、文件和会话等其他动作不写入；旧非白名单记录在分页前排除，不删除历史数据。
长任务的 Operation 状态与 SSE 仍服务发布流程，日志页不再以长任务进度列表作为操作记录。

模版详情的 `?version=N` 固定已保存历史版本；成员用量 `?from=usage` 保留返回用量列表的来源，
`?limits=edit` 打开既有个人限额表单。新建/编辑的 `?step=preview` 标识预览步骤；其草稿仍只存内存，
刷新或直接访问缺少已准备预览的地址时，新建回创建方式选择页，编辑或历史预设包链接回配置，不自动创建或发布资源。弹窗与资源选择抽屉属于页面操作，
不会把未保存内容或确认状态写入地址。导航仅清除自己管理的参数，保留 `?api=` 及宿主参数。

`console-router.tsx` 统一侧栏、页内导航与历史遍历，操作忙碌时锁定；浏览器返回时先恢复当前历史条目，
再沿用未发布批次退出确认，取消保留原 URL 与草稿，确认后才真正切换。保存完成的定位同步不重发写请求。
成员用量深链通过 `admin.members.get` 按 ID 查询公开资料，不扫描整个目录，也不依赖列表中的对象。
创建成员深链先确认管理员身份，再展示创建表单。

Vite 开发与 preview 服务已有 SPA fallback。生产静态服务器必须把前端路径回退到 `index.html`，
并保留 API 与静态资源自己的路由；不能将 API 错误改为 HTML。仓库目前没有管理端生产反向代理配置，
部署方需配置等效规则。以专用管理端域名的 Nginx 为例：

```nginx
# /api/ 的代理由部署方配置，优先于前端回退。
location /assets/ { try_files $uri =404; }
location / { try_files $uri $uri/ /index.html; }
```

本路由表以域名根路径部署为约定；前后端可跨域，API 地址仍沿用公开配置解析。

### 独立发布产物

`pnpm build:release` 在 Node 24 环境构建后端、体验页、管理端和静态文档站，输出至
被忽略的 `.scratch/releases/kit-*` 独立目录。后端由 `pnpm deploy --prod` 收集生产依赖，
入口为 `server/dist/bin.js`（相对于发布产物目录）；三个静态站点位于 `sites/web`、`sites/console`、`sites/storybook`。
`release.json` 记录构建时的提交与工作区修改状态，不把本地产物等同于已发布版本。
成功后生成固定入口 `.scratch/kit-release.tgz`，仅在完整打包成功后替换该压缩包。
文档站的 prebuild 会重建 chat-ui，因此在其他应用构建完成后单独构建，避免并发清理依赖产物。
独立发布使用 Next 内置 Webpack，显式执行原有 prebuild 与搜索索引复制，避免依赖
Turbopack 编译进程的临时监听端口；文档站自身的开发及默认构建命令保持原配置。

发布产物不复制 `.env`、`.env.development`、`.env.production` 或本地数据库；凭据由部署环境仅向后端注入。
服务端只在入口位于仓库 `apps/server/` 时读取模式文件。发行包，包括解压到 checkout 子目录的副本，只使用平台环境。
加载器位于 `apps/server` 但解析失败时，
错误继续抛出，不当成发行包回退。
数据目录与本地资源必须位于持久化磁盘，独立于可替换的代码产物，并避免并发启动多个写实例。

## Apple Silicon Mac 实时协作

可信员工主窗通过受限 IPC 请求共享与执行。无脚本的悬浮控制条没有 preload、业务分区或工具调用接口。主进程持有用户选定的目标、显式接管状态与执行生命周期。普通键鼠活动不会自动暂停。输入前按决策帧核对本机辅助功能焦点，原生控件引用不进入模型消息。专用工具清单仍由 local-worker 的授权账本核验，不扫描工作区。远程委派和实时指令共用一个桌面执行器。主进程统一持有逐任务或当前目标自动执行的授权，Skydive 目录不提供通用本机工具的会话自动执行开关。固定版本的 Qwen 视觉循环及其测试隔离在 `apps/desktop/vendor/skydive`。
服务端按成员与会话校验视觉推理、音频交换和工具结果。语音连接和共享状态仅保留在当前进程内，部署多副本时需要粘性路由。体验会话索引的 `runtime_json` 仅记录用户手动选择的 `text_steer_enabled` 布尔偏好。协作期间临时开启引导，结束后恢复该会话的选择。密钥只在服务端使用。音频、屏幕帧不写入数据库和日志。见[桌面部署](desktop-deployment.md)。

## Server 内部结构

上游 SDK 使用 npm 正式发布的 `@openagentpack/sdk@0.11.0`，由精确版本与
`pnpm-lock.yaml` integrity 锁定，不再依赖仓库内归档或修改 SDK 编译 chunk。
server 仅使用 SDK 公开导出，浏览器仍只消费安全的 session-events 子入口。

```
apps/server/src/
  app.ts            createApp(config) 初始化 Nest 应用，由调用方监听
  bin.ts            CLI 读取配置、监听端口、处理 SIGINT / SIGTERM
  config.ts         env 解析与校验（失败即退出，不带默认凭据跑）
  controller/
    admin/          管理端控制面（/api/admin/*）
    staff/          员工端数据面（/api/kit/*）
    meta.ts         健康检查、公开配置与 Logo 接口
  http/             共享请求管线、路由装饰器、SSE 和 OpenAPI 3.1
  service/
    admin/          管理端的目录管理、成员管理、资源发布与调试等用例
    staff/          员工端的已上架智能体查询与本人会话操作
    shared/         共享会话运行时、本地及 Keycloak OIDC 认证、用量与确认等业务类
  entity/           一表一类的实体定义与三库 TypeORM 映射
  store/            异步数据库接口、SQLite / MySQL / PostgreSQL 驱动、共享结构与迁移生成
  gateway/
    types.ts        ProviderGateway 和批次资源接口
    bailian/        百炼 SDK 与建会话、消息 delivery 及 Inbox 查询、编辑、引导、撤回的 REST 适配
    mock/           离线会话、目录与模拟发布
    shared/         共用的结果转换、错误及 YAML 声明与计划适配
  module/           Nest 应用与 Controller 注册、数据库初始化与应用级实例管理
  utils/            注入令牌、密码与签名、UTC 日期、事件缓存、限流和指标
```

Controller 调用 Service。Service 直接读写业务实体，跨域复用的业务逻辑由 `service/shared/` 下的 Service 提供。Provider 访问经 Service → Gateway。
管理端和员工端由 `module/http-controllers.ts` 中各自的 HTTP 模块注册。Controller 按域注入 Service。
员工端会话目录、线程、审批和 SSE 入口共享 `KitSessionService`，管理端调试线程由 `DebugService` 处理。
业务校验、计算和数据映射由对应 Service 的实例方法实现。成员额度准入由 `UsageLimitService` 判定，普通会话操作和事件流共用 `SessionRuntimeService` 推导会话状态。
目录资源校验由 `CatalogResourceService` 查询 Provider，会话历史和审批快照由 `SessionHistoryService` 查询。认证请求解析和 SSE 传输位于 `http/`。
例如会话归档由 `KitSessionService` 调用共享 `ConfirmGate` 消费一次性令牌，签名和校验由 `utils/confirm-token.ts` 提供。
`AdminCatalogService` 管理目录条目，`StaffCatalogService` 提供已上架智能体的列表和详情，并为本人会话搜索匹配智能体名称。
Nest 按业务域注册 Service，构造器以 `@Inject(类名)` 取得共享业务服务和 StoreDatabase。配置、Gateway 接口及事件缓冲等运行时值使用各自的注入令牌。管理端和员工端共用同一应用中的会话运行时、限额和确认闸门实例。
每个发布批次的 `DraftRuntime` 持有动作表、在途请求和关闭状态，各子路由共用这一实例。
`@KitRoute` 使用同一份 Zod 合同注册 Nest 路由、校验请求并生成 OpenAPI。
在线文档与离线生成使用相同的 Controller 清单。
HTTP 边界接收退出信号后取消流式请求，HTTP 停止监听后释放共享上游订阅并关闭数据库。
依赖规则在 [Server AGENTS.md](../apps/server/AGENTS.md) 列出，统一由 `pnpm check:architecture` 执行。
[ADR-0034](adr/0034-nestjs-server.md)

关键不变量：

1. **Provider 访问经 Service 和 Gateway**。Mock 与真实 SDK 实现共享 Gateway 合同。
   `module/gateways.ts` 将文件和 Skill 素材存取依赖传入适配器。批次上传、内容复核及暂存目录清理归
   `service/admin/resource-draft/`。该模块还负责持久化成功证明、核对回执，并在可恢复阶段释放暂存。
   共用的发布器先验证修订号和计划指纹，再调用当前适配器提供的执行函数。
   SDK 的形状事实（list 返回 `{data}`、会话只认
   声明键、建会话必须带 environment、apply 需走 backend 感知的 sync 等）记录在
   `docs/research/sdk-session-runtime.md`，改 gateway 前必读。
2. **事件不落库**。Kit 数据库存 catalog、已保存模版配置目录与不可变配置版本、成员目录、session 本地索引、成员累计用量数值快照、
   删除阶段、月度限额数值增量与请求幂等索引、兼容 Credits 账本、operation 与审计。快照只含归属与运营字段，不含事件、消息正文或
   附件字节。ADR-0038 允许将主会话事件单独写入 MongoDB，每条消息一个文档。默认由本地实时流在主会话进入 idle 或 failed 时入队，
   消息副本通过公网回调入队时须显式选择 `webhook`。缺省连接本机 MongoDB。设为 `off` 时不回写正文，员工历史直接读 Provider，游标原样透传。
   设备服务可独立接收已验签的终态通知，侧库只记录通知身份、会话与消费状态。通知只唤醒已有轮次的核对，不能直接派单。
   启用副本时，调度器与历史请求共用同步流程。关系库只保存任务、发布版本与定稿末条编号。
   每轮同步先撤销旧发布版本，按代次写入不可见正文，检查封印和代次后激活。旧代正文、未完成的写入和已删除会话均受代次保护。
   完整校验后才发布跨库版本，物理序号和本轮回放位置分开。首页核对云上末条和两库版本、可见事件顺序。未对齐时在请求内补同步，
   最多尝试 3 次。续页只读取同一版副本，版本失效要求从首页重读。`last_event_at` 只排序会话列表，实时流仍直接订阅 Provider。
   首次发出远端体验会话删除请求前必须完成补同步。删除成功后先封印并逻辑删除 MongoDB 正文，再清理关系库索引。恢复流程见协议。
   成员密码仅存随机盐与 scrypt 派生值，不保存明文；Provider 凭据不落库。
3. **凭据不出服务端**。`config.ts` 解析的 Provider 凭据经模块显式传入 Gateway，错误与日志脱敏。
4. **破坏性动作两段式**：`plan` 发一次性 `confirmationToken`，执行请求必须回传
   （字段名是 snake_case：`plan_id` / `confirm_token`）；上下架同样走这条闸门。
5. **路由鉴权**。每个 Kit 路由声明公开、成员或管理访问，由全局 Nest Guard 按实际命中的接口校验。
   HTTP 边界沿用 Express 的 pathname。Guard 放行后再运行身份限流、草稿与 Operation 归属检查。
6. **单实例假设（v1）**：事件缓冲、限流令牌桶、确认令牌的「已消费」集合、成员刷新队列和
   会话写入 / 删除互斥都在进程内存，
   各存储后端均按单实例使用。多副本部署需要 sticky session（同一 `subjectId`/会话固定到同一副本）
   或把这些进程内状态换成共享实现（`EventBuffer` 已接口化，预留 Redis adapter）；在此之前不要
   水平扩容，否则重连重放与限流都会失真。

### 数据库接入

`loadConfig` 解析 `KIT_DB_DRIVER`，启动时经 `store/connect.ts` 打开数据库。
`entity/tables/` 的装饰器定义当前结构。每个类对应一张表，属性和类装饰器记录字段、主键、索引、外键和检查约束。
TypeORM DataSource 直接注册原始实体类，按当前连接的方言绑定列、约束和索引。空库在锁内使用驱动根据实体元数据生成的 DDL 建表，写入初始数据和版本记录。
开发服务启动和热重载时会为可推导的 Entity 变更登记迁移。已有库从 `store/migrations/` 加载待执行的升级步骤，按版本推进。MySQL 在迁移锁下保存步骤进度并核对 DDL 执行结果。
已达当前版本的数据库按实体校验结构。历史升级与建库共用版本登记表，业务查询沿用同一 SQLite 连接或外部数据库连接池。
随后 `module/infrastructure.ts` 调用 `StartupService` 标记中断操作和待核对的发布批次，并应用默认 Credits 策略。
默认 SQLite 从 `KIT_DATA_DIR/kit.sqlite` 打开。MySQL 8.4 和 PostgreSQL 从 `KIT_DATABASE_URL` 连接已创建的数据库。
应用装配将同一 `StoreDatabase` 注入各个 Service。附件归属、成员登录凭据和预设包由各自的 Service 通过 EntityManager 读写。
模版更新、目录关联和额度结算由对应的业务 Service 协调。事务内各个 Service 使用同一连接，任一步骤抛错时一起回滚。
SQLite 的读写排队保护单连接事务。MySQL 和 PostgreSQL 使用连接池并沿用单实例写入顺序。
`server-database-drivers-in-store` 限制数据库驱动的归属，`server-typeorm-in-persistence` 限制 TypeORM 导入。

### 员工 OIDC 登录

公开客户端由 Web 的 Keycloak 适配器执行授权码与 PKCE 流程。机密客户端由 Kit Server 创建
一次性登录状态，Web 沿用已登记的网页回调，将授权码和状态交回 Kit，由后端认证客户端并完成 PKCE 换票。
机密模式启用 PAR 时，Kit Server 在浏览器跳转前向该 Realm 推送授权参数。
数据库保存短期登录记录，供多实例原子消费授权码回调和待绑定身份。Kit Server 在登录时验证企业令牌与
`(iss, sub)` 绑定。机密客户端还会验证 ID Token 的客户端受众、交易 `nonce` 和两枚令牌的用户标识，
通过后才为已有成员签发 Kit 会话或进入首次绑定。公开客户端在成功后清除内存中的企业令牌。
机密客户端的企业令牌只在后端使用。后续业务请求通过 Kit HttpOnly Cookie 鉴权，账密入口复用同一会话服务。
会话、附件权限和用量沿用此稳定身份。允许自助入驻时，员工密码开启则显示不包含个人信息的欢迎弹窗。
员工可验证原 Kit 账号并关联，或直接进入无密码独立账号。选择前取消不建号，独立账号不可合并。关闭员工密码时自动创建无密码成员。
密码开启时可在「账号与安全」为原成员设置账号密码，已设密码的成员可修改密码。已有密码的未绑定员工可主动关联未占用的企业身份。
公共和机密网页客户端复用 SDK 待绑定状态，确认成员后才开放业务页面。
Console 的成员列表可查看绑定状态，管理员可解除已有绑定。恢复已撤销的企业访问使用管理端绑定 API。

Keycloak 独立部署，SDK 的宿主接口隔离浏览器认证库。其他企业身份源可在同一 Realm 上游
代理，关联到原 Keycloak 用户。部署步骤见[服务端 README](../apps/server/README.md)，
信任关系见 [ADR-0032](./adr/0032-keycloak-member-oidc.md)。

### 管理员 OIDC 登录

两端可共用 Public 或 Confidential 客户端。登录交易、回调、账号类型和 Cookie 按目标平台隔离。
员工 Web 与 Electron 均走员工入口。管理员密码登录、员工密码登录只验证平台账号，独立控制开关。
企业登录校验来源与签名后，先核对该端配置的完整组路径，再恢复绑定或创建账号。未配置组时允许所有
通过企业认证的用户进入该端。会话闲置 12 小时或登录满 7 天到期。仅 A 记录的原机密双组部署
保留原有无组员工准入和管理端 60 秒组复核，新部署在登录时判定企业准入。详见[升级手册](auth-delivery.md)。
旧令牌主体通过带确认的管理接口迁移，持久化映射和审计读取范围。架构决策见
[ADR-0035](./adr/0035-keycloak-admin-oidc.md)。

### 成员累计用量与删除协调

Gateway 从 SDK 公开 `getSession().attributes` 读取累计 usage/stats，`member-usage` 按
本地 `member_id = subjectId` 遍历全部 experience 会话，`session-usage` 按 session_id
替换数值快照。管理端经 console 本地 AdminClient、成员用量控制器和 admin hooks 读取缓存和采集进度，
不直接访问 Provider。详情分页不限制汇总范围；Agent 筛选同时作用于汇总与明细。

成员列表只调度当前页成员，普通读取使用 60 秒 TTL，新建待采集会话可提前刷新。同一成员
刷新合并，进程内最多 4 个有效采集任务，详情等待 15 秒后标失败并忽略迟到结果。SDK 详情
API 无取消信号，因此不能保证超时底层 HTTP 立即结束。按游标分批扫描，服务重启后可重新
扫描；逐会话采集版本保证迟到结果不能覆盖较新或已封存的快照。某条失败保留以前已知数值
并标明失败，其他会话继续采集。

成员会话删除经过原有 plan 与显式确认后，由 `session-mutations` 拒绝新的消息、审批等
写入，并等待已进入的写请求结束。`session-deletion` 确认执行已结束（待审批也须中断），
重新查询用量，事务提交快照后才向 Provider 发 DELETE。远端删除与本地存储不是跨系统
事务，因此 `session-deletions` 持久化准备、封存、删除中、结果不明与已删除阶段。
结果不明时维持写入保护；重启后仍按阶段核实，不盲目恢复发送或自动重放删除请求。
重试采集不能覆盖此前已发出 DELETE 的持久事实，GET 仍存在不能消除网络错误带来的
不确定性。发出 interrupt 后的保护也保留到显式删除完成，避免旧请求迟到时影响新执行。

远端删除成功或会话详情明确返回 404 后，Kit 在同一事务中移除正常会话索引，并保留成员会话的
归属、删除标记、已采集数值和时间。尚未采集的会话仍计入历史会话数，指标保持未知。
删除前的用量采集保护只应用于真实本地成员的 experience 会话，
匿名 / 外部 JWT 和 admin_debug 不加入成员统计。
这条链路不增加事件存储或 SDK 转换。累计展示与月度限额使用不同的数值索引。

### 成员月度限额

`service/shared/usage/usage-limits.ts` 在既有订阅就绪、工具审批与删除保护之后、Gateway 消息发送或
允许工具执行之前检查真实本地成员的月度状态。限额服务维护默认和个人配置，共享计量服务 `service/shared/usage/usage-accounting.ts` 保存
首次计量时间、逐会话累计基线、执行受理月、每月增量及请求指纹/结果 ID，不保存事件正文。
体验会话的 `kit_sessions.last_ended_input_hash` 保存最近一次观察到的已结束主输入 ID 摘要。迁移 `051_session_ended_input` 对旧会话留空，不从运行状态反推输入。会话事件流按原值条件更新，水合前等待同一会话的在途写入。摘要仅用于拒绝过期引导，删除索引时一起清理。
`service/shared/usage/quota.ts` 对本地成员仅记录 Turn 运营索引，匿名和外部 JWT 保留兼容 Credits 行为。

读状态与发送共享成员级串行锁，未删除会话读取最新 Provider 数值后再判定。已删除会话使用本地快照；
远端提前消失时，快照缺失或倒退的维度沿用限额账本中最近一次有效基线，已有未知标记继续生效。
结清已删除会话的待确认请求后再判定新消息的准入。
启用指标无法确认时拒绝新消费。有限额的成员在上一轮尚未结束时不能并发开始下一轮；确认
结束仍依赖 Provider 主会话状态与历史，不把子线程 idle 当作结束。成功受理请求可幂等回读，
发送结果不明则持久化保护，重启后也不盲目重发。拒绝审批、中断和确认删除不受额度阻止。

首次数值只建基线；以后增量归到最近一次 Kit 受理执行的 UTC 月，跨月一轮归开始月。
Provider 只有累计统计，状态结束与统计写入未被证明原子同步，延迟指标可能归到下一次受理月；
因此这是后续发送管控而非精确月账单或单轮硬上限。页面与协议必须公开这个边界。

体验页 `MemberUsageView` 从既有 `useUsageLimits` 的同一状态响应展示每日 Token、每月 Token
和每月执行时长卡片。每日卡直接消费 `day_state.tokens/day/reset_at`，共享限额卡片与 MeterBar，
周期文案分别使用今日/本月已用、每日/月度上限；日与月分别呈现服务端状态。未知用量不显示为零，
刷新失败保留已有快照并提示错误；逐日热力图不作为日限额或重置时间的事实来源。
用户端 Token 展示经 `lib/format-token-count.ts` 统一使用英文千进制 K/M/B/T，最多两位小数、
去末尾零并处理舍入跨单位；完整值保留在原生悬停提示中。卡片、热力图及超限提示共用此规则，
仅改变文字表示，进度条及准入判断继续消费原始数值，执行秒数与 Credits 不缩写。
`lib/beijing-time.ts` 统一将绝对时间转换为 `Asia/Shanghai`，覆盖重置、计量开始、最近采集及
申请/审批记录，不依赖浏览器时区。后端 UTC 计量不变；日聚合键对应的北京时间起点为 08:00，
每日卡与热力图明确标出分界，不将服务端日聚合量重新解释为北京零点至零点的用量。

## 数据流（会话订阅与一轮执行）

以下是默认 Kit Server 链路，既有 `useChat(sessionId)` 调用方式不变。

1. 页面选择会话，Controller 建立 `/stream` 实时订阅。员工端走 `/api/kit/sessions/:id`，
   管理员调试走 `/api/admin/debug/sessions/:id`。上游就绪后服务端发 `ready`，
   Controller 再通过各自的 `/events` 读完历史分页，同时缓冲实时事件。合并后发布并开放发送。
2. 用户发送消息，SDK 保存独立的乐观消息。服务端校验归属，上游就绪后按需核验运行状态，再调用
   `gateway.sendEvent()`。消息与审批 POST 都只发送一次，断流恢复不会重发业务请求。
3. gateway 通过 SDK 的 `snapshot` 模式消费完整 `SessionEvent`。server 在内存中维护
   业务状态索引和独立的有界实时日志。每次有效实时更新分配 `epoch:sequence`，以 SSE `id` 下发；
   `event_id` 是事件身份，不能用于充当传输游标。
4. SDK 对同 `event_id` 做快照替换并重建投影，保持首次展示顺序与稳定分片 ID；React adapter
   订阅消息、子线程、产物、执行阶段和审批待办；chat-ui 按分片顺序渲染。
5. 主会话进入 `idle` 且不含 `requires_action` 时本轮收敛，连接继续保持。`requires_action`
   保持等待审批，普通消息禁发，草稿仍可编辑。停止、失败、中断与网络状态独立表达。
6. 审批待办由最新主状态的 batch/call 标识定位。审批卡展示冻结的实际工具参数，允许与拒绝
   均为一步直提、每次只处理一项；server 再读 Provider 历史校验归属、当前待办与重复响应，
   经 gateway 写入 `tool_approval_response`。未知工具协议只读展示。详见 `docs/protocol.md`。
7. 上游断流结束本代订阅，浏览器带 `after` 重连。有效游标重放实时变更，失效时
   Controller 在 `reset → ready` 后通过 `/events` 重建历史并保留乐观消息。
   最后一个订阅者离开时，仍运行的回合由服务端有界跟踪。事件正文保存在内存中。

默认附件与产物下载继续由 `/api/kit/files/:fileId/download` 代理，浏览器不持有 Provider 凭据或
预签名 URL。Kit 协议 v3 要求 Server、SDK、Web/H5 和 Console 同步升级（ADR-0028）。

## YAML 资源批次与管理员调试

Kit 仅提供 YAML 批次的资源创建、校验、Plan 与发布，不提供目录 Project、Build 或源码版本管理（ADR-0018）。
路由按管理员和批次身份绑定独立的 DraftResourceService，ResourceDraftGateway 仅处理本批声明，无物理项目路径参数。
ProviderGateway 不继承目录接口。server-no-directory-sdk 禁止 server 生产源码依赖 SDK 目录与源码版本入口。

当前 YAML、Kit 修订号、SDK state 检查点和成功证明按 draft_id 保存到 Kit 数据库。网络等待期间不持有事务。
SDK 管理 state 语义与资源差异；完整本批资源使用 create-only scope。File/Skill 字节使用独立受控暂存，
MCP 候选只来自当前声明和显式填写、导入的官方配置，不扫描历史主项目。
声明和 state 均为空时仅生成 SDK 只读空计划，不刷新远端；前端直接进入预览且保留空批次。
空声明仍有 state 时拒绝规划，空批次不能执行发布，不产生成功回执。

Provider 凭据由部署配置解析后显式注入 SDK 运行时；Vault 值仅存批次独立内存 Map。
Kit 在配置副本的 Vault 密钥字段中解析随机引用；SDK 关闭全局环境变量展开，提示词与初始化正文按字面值处理。
运行链路不写 process.env；YAML、state、回执及日志不保存明文凭据。重启后未发布值须重新输入；
已完整成功后的收尾只读取 state 与成功证明，不重新解析已发布密钥。

Plan 绑定主体、批次、修订号、YAML/上传内容哈希与 SDK 计划；显式确认后再次规划核对，执行同一计划。
SDK 执行本批新建 Agent 的请求时，Kit 在原有工具列表上统一注册七项直调工具、清单、扩展调用和澄清入口，
保留管理员配置和 Agent 指令。既有 Agent、历史版本及会话不补录，
导入后直接引用的远端资源不触发创建。此步骤不读取个人电脑的配置或本机工具清单。
SDK 0.11 的 Agent 声明只支持内置工具和 MCP。Kit Server 在装配时通过 SDK 的公开入口 `setDefaultFetch`
安装一次传输适配器，用 `AsyncLocalStorage` 隔离并发的已确认批次，保持 Node 全局 `fetch` 不变。
适配器只处理当前发布上下文中发往目标工作空间的 `POST /agents`，写入前校验项目标记与计划中的资源名，
其余请求原样转交。发布成功后按回执中的 ID 和版本回读十项声明并核对名称、说明及参数。
建会话时读取目标版本，完整匹配时固定版本并在原 system 后追加文件来源规则，不提交 tools。未核实的版本沿用普通会话引用，本机授权必须再次核验。
SDK 仅在 Kit 显式选择 `resultDetail: "structured"` 时返回语义指纹、逐资源身份与安全错误合同。
SDK 默认模式保持原返回结构与异常语义，Bailian CLI 不接入此新模式。
Gateway 以白名单将结果投影成 Kit PublicationReport，Operation 在成功证明/回执/清理之前保存终态报告；
StateBackend 边界失败也保留已取得结果。服务与 UI 不识别 SDK 异常或解析 Provider 文案。
报告是执行事实，完整成功证明和批次恢复阶段仍归 Kit 控制；`retryable` 不触发写重试。
完整成功后先写成功证明，再验证六类绑定、保存最小回执，最后清理声明、state、证明和上传暂存。
部分成功、未知结果或重启中断保留现场，禁止自动重发。待核对的批次退出活跃范围，可按原 ID 查询，
有成功证明时可按原 ID 收尾。管理端观察到发布终态失败后，根据服务端恢复动作展示失败提示并重置表单。
下次从独立的空批次开始。成功后的清理失败只重试收尾。
退出使用批次清理凭证、阶段检查、在途请求等待与互斥保护，不能因另一浏览器打开页面而丢弃已有内容。

追加迁移将旧 directory 批次原记录、回执和关联文档原样存入 kit_retired_directory_drafts，
从活动集合移除并释放管理员名额。原磁盘项目、state 与成功证明文件保留，不自动读取、转换、清理或调用远端。

管理员调试通过远端 Agent ID/版本和运行时引用创建 admin_debug Session，不需要项目声明或 Catalog。
已有项目来源的 Session 保留元数据并可继续通过 Session ID 读取和操作，不再支持按项目声明创建或枚举。
调试继续复用 SessionService、共享 SSE pump、审批和文件服务，保留用途、主体隔离及 Provider 就绪检查。

## 自建百炼后端接入

`ChatProvider` 是前端到业务后端的适配合同（ADR-0007），不是多服务商抽象。上游仍为
百炼 Managed Agent。Controller 接收 SDK `SessionEvent`，组件消费转换后的 `ChatMessage`。

```text
Kit Server → KitClient → createKitChatProvider ──────────────────────┐
                                                                  │
自建后端 → 原始 SSE → @openagentkit/sdk/providers/bailian → SDK session-events 转换 ─────┤
                                                                  ↓
                            ChatProvider → Controller/Store → useChat → UI
                              转换策略        调用并持有消息     ChatMessage
```

- `createKitChatProvider(client)` 转发 Client 的独立历史分页及五项会话能力，保持请求路径、Kit 控制帧
  与游标行为。KitClient 也结构兼容此合同，既有 Controller 调用无需迁移。
- 两个 Provider 工厂显式使用 `transformSessionEvent` 作为 `transformMessage`。该纯转换将
  `SessionEvent` 整理成消息与 Artifact，位于 `messages/`，不调用 SDK 运行时。
  自定义 Provider 可覆盖规则；省略时由 Chat 使用相同默认规则，保留旧五方法调用行为。
- `createBailianChatProvider` 接收 RequestClient 与 `openStream`、`listEvents`、
  `sendMessage`、`interrupt`、`toolApprovals`、`submitToolApproval` 六项操作配置。
  `buildRequest` 构造地址和参数，`mapResponse` 映射响应；Provider 统一执行请求，
  管理解帧、历史分页、就绪屏障、资源清理与 SDK 纯转换。应用鉴权在 Request 中配置。
- SDK 的 `createBailianSessionEventNormalizer` 维护百炼原始事件的累计转换。Kit 不复制
  内部累加器，不加载 SDK Node 主入口；完整正文路径显式关闭脱敏与截断，不改变 SDK 默认值。
  `SessionEvent` 类型也从同一浏览器子入口引用，纯浏览器类型检查无需加载 Node 声明。
- Chat 持有最新事件 ledger，按线程从当前快照重建临时消息列表，并逐事件调用 Provider 的
  `transformMessage({ messages, event, identity })`；返回的消息由 Chat 持有。转换不修改原始
  事件、不维护跨调用缓存，保留稳定消息和分片身份，支持同 ID 替换、清空及产物撤回。
- Controller 统一安排订阅重试，保持乐观消息、快照替换、执行状态及审批编排。适配器每次
  只处理一次连接，不另开重试循环、不重发消息和审批。
- 标准事件 Provider 必填 `listEvents`。Controller 在实时连接就绪后读历史分页并归并缓冲事件。
- `useChat({ sessionId, provider })` 可以脱离 `KitProvider`。显式实例优先于 Context；
  实例与会话稳定时保持连接，切换或卸载释放旧订阅并隔离迟到回调。
- 自建后端负责会话权限、实际发送与审批校验、历史完整性及真实上游订阅就绪保证。
  Session 创建与列表、文件上传下载由调用方后端管理，不进入 ChatProvider 五方法合同。

原始模式在初连与重连时均完整重建历史，没有 Kit 传输游标。没有分片水位的 `in_progress`
历史不能作为后续增量正文的追加基线；SDK 保留可确认展示并等待权威完整快照。订阅、历史与
实时缓冲合并完成后才开放 ready，不能把 HTTP 200 或首条业务消息当作通用就绪保证。
同 ID 历史/缓冲冲突缺少版本证据、或仍有未解析消息身份的孤立内容分片时拒绝 ready，
不假定会话空闲。详细恢复合同见 `docs/protocol.md`。

## 浏览器与自定义宿主接入

- 默认应用启动时读 `GET /api/config` 得到 `apiBaseUrl` 与能力开关；**禁止假设同源**。
  自建后端模式通过调用方运行时配置明确提供接口基地址，同样不假设与页面同源。
- `resolveApiBaseUrl` 优先级：`window.__OPENAGENTPACK_KIT__.apiBaseUrl`（宿主注入） >
  显式地址（默认应用来自 `?api=`） > `/api/config` 返回的 `apiBaseUrl` >
  `location.origin`。origin 仅作无其他地址时的引导兜底，不能覆盖明确的跨源配置。
- 管理端令牌按规范化后的完整 `apiBaseUrl`（含路径前缀）隔离保存；改变地址不继承其他
  后端的令牌。无目标的旧版令牌只允许迁移到当前 Console origin 的根后端；跨域或其他
  路径须在显示目标地址的登录表单中重新输入。公开配置探针始终不携带管理员令牌。
- 公开配置含 `adminAuth` 时，Console 走企业登录，使用当前管理 Cookie 和公开会话标识。
  服务端校验会话标识以隔离同一浏览器中登录身份不同的标签页。
- 体验页先公开读取配置，再向最终 `apiBaseUrl`（含路径前缀）携带 Cookie 请求当前成员。
  SDK 的 Cookie 认证控制器管理登录、前台活动、恢复、撤销与固定身份 Client；React 的
  `useMemberAuth` 绑定生命周期，页面仅在认证完成后挂载 `KitProvider`。退出、过期或 401
  取消旧 Client 的 HTTP/SSE，按 generation 重建整棵业务页面，清理会话、草稿和附件。
  等待响应头和读取正文都受身份取消信号保护；自定义 fetch 忽略 signal 时也结束旧请求，
  并取消迟到响应的正文，不额外增加请求超时或重试。
  恢复或撤销遇到网络错误时显示重试，不回落为匿名，不向另一后端转发旧令牌。
- 体验页的 `src/lib/host.ts` 读取注入的宿主能力；能力缺失时回退浏览器实现。
  体验页锁定亮色（bailian 外观不启用暗色），不读取系统或宿主的主题偏好；文件下载优先调用宿主
  `saveFile`，不支持时统一走 `saveBlobInBrowser`，不在业务组件重写对象 URL 下载逻辑。
- 体验页在发送这一用户手势内按需申请浏览器通知权限。SDK 从 Provider 主会话状态事件投影
  `providerTurn`。体验页观察到当前会话的回合运行、累计运行超过 5 分钟且正常完成时，通过
  Web Notification 提醒。审批等待和重新调度暂停计时，点击通知聚焦页面。通知权限与展示留在体验页，
  API 不可用、权限未授予或展示失败时静默降级。

## 安全边界

管理端「成员管理」通过独立 `members` 路由 → service → store 创建本地账号，不经
ProviderGateway，不改变 SDK 或 ChatProvider 合同。成员列表只读取公开资料；
自动生成密码仅随创建响应返回一次（`Cache-Control: no-store`），不进入列表、审计或浏览器
持久存储。自定义密码不回传。成员凭据与企业身份绑定见 ADR-0010、ADR-0011 和 ADR-0032 的状态更新。
密码验证和登录令牌签发在服务端执行。Kit 数据库存令牌哈希和有效期，每次请求校验。
独立登录之间分别撤销；退出或到期终止对应的已建立 SSE，不中断 Provider 的 Agent 执行。

| 边界 | 措施 |
| --- | --- |
| 凭据 | 只在 Kit Server 或自建后端的 env / 密钥管理；不进库、不下发、不入日志（脱敏过滤器） |
| 终端用户 | 成员密码和企业登录均使用稳定 `member_id`，会话与用量按 `subjectId` 过滤；未登录的业务请求返回 401 |
| 管理端 | 管理员 Cookie 会话或独立的机器服务身份。Guard 验证 `admin` 身份，审计记录稳定主体标识 |
| 成员目录 | 管理员可查询及创建成员。同一账号类型的用户名大小写不敏感且唯一，密码只存加盐派生值 |
| 流量与体积 | 按 subject 令牌桶限流（429 + `retry-after`）；JSON 与上传分别有请求体上限（413） |
| 观测 | `GET /api/admin/metrics`（Prometheus 文本）；label 只用路由模板/方法/状态码 |
| 跨域 | `KIT_CORS_ORIGINS` 白名单，支持 loopback 端口通配（`http://127.0.0.1:*`，默认已含）；通配对非 loopback 域名一律忽略 |
| 文件 | 上传记录 subjectId；历史挂载索引只迁移唯一 subject 的归属，歧义拒绝且不覆盖已有上传记录；下载验证归属或本人 Session 的 Provider Artifact；不下发预签名 URL |
| 破坏性动作 | plan → 一次性确认令牌 → 执行；缺令牌 409/400 拒绝 |

## 上游恢复能力边界

本节描述默认 Kit Server → SDK 的网络接口；自建后端原始流的恢复由上述 ChatProvider 链路负责。

Kit Gateway 将上游连接错误交给 SSE 消费方处理。浏览器恢复订阅，游标失效后用独立历史分页收敛。
提交前由服务端等待上游就绪并校验会话运行状态。自动恢复只涉及读取和订阅。

SDK 恢复时避免把无分片水位的 in_progress 历史与新 delta 直接相加；中间文本可能暂时被
当前连接的局部快照替换，最终以 completed 全量快照收敛，不承诺断流期间逐字无损连续。
