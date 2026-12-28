# 目录与放置规则

## 顶层

```
apps/            可运行应用（server / web / web-vue / console / storybook / desktop）
packages/        可复用包（sdk / device-sdk / device-server / chat-ui / chat-ui-vue / eval / local-tools）
assets/          生成产物（当前为 assets/skills；dist 不入库）
docs/            权威文档（见 AGENTS.md 权威顺序）+ adr/ research/
scripts/         仓库级脚本（start、dev、kit、skills、check-docs、check-no-inner-deps、lint-changed、build-release、desktop-release）
.githooks/       本地 hook（core.hooksPath）；完整本地验收使用 pnpm gate
```

- `packages/local-tools` 放 Node 本机执行能力和回环 CLI。页内工具的跨端 DTO 归 SDK 的 `protocol`，
  授权与待办编排归 `sessions`，两个体验页通过 `src/lib/local-tools.ts` 适配各自宿主。
  桌面主进程管理选择器与生命周期，`src/main/local-worker.ts` 是唯一桌面运行时入口。
- `packages/device-sdk` 是独立宿主共用的版本化包。委派声明与候选投影归 `src/registration.ts`，
  路由与渠道合同归 `src/routing.ts` 和 `src/channel.ts`，受信 Node 成员客户端归 `src/client.ts`。
  `src/device/` 实现出站协议、设备私有账本与领单循环，通过 `src/worker.ts` 独立构建。
  受限 Codex 驱动与 CLI 留在 `examples/`，由 `examples/tsup.config.ts` 单独打包，不进入 SDK 生产包。
- `packages/device-server/src/` 负责定向派单、租约、开工许可和 SQLite 设备侧库，协议复用设备 SDK 的 `/protocol`。
  `apps/server/src/service/staff/` 负责成员身份、额度和 MA 原轮核对，`module/device-runtime.ts` 在 Nest 初始化前有条件装配，
  受信宿主接口由 `apps/server/src/module/device-host.ts` 装配。具体触发规则、消息传输和渠道送达账本由接入方维护。
  跨仓交接使用锁版本的包，不引用另一仓的源码或私有分片。设备状态、数据库及配对信息均不得提交到 Git。
- 上游 SDK 使用 npm 正式发布的 `@openagentpack/sdk@0.11.0`，由精确版本与
  `pnpm-lock.yaml` integrity 锁定。
- `scripts/start.mjs` 按 `KIT_ENV` 分流。`pnpm start:dev` 在 `.env.development` 和旧 `.env` 都不存在时
  交互配置 Mock / 真实百炼并生成管理员令牌，写入 `.env.development`；已有文件原样复用，然后接续
  `scripts/dev.mjs`。`pnpm start` 读取已有的 `.env.production`，构建并启动服务端，不进入开发编排，
  也不从旧 `.env` 复制。旧 `.env` 只在开发命令启动时复制到缺失的模式文件，之后不再读取。
  未设置 `KIT_ENV` 时 `scripts/start.mjs` 退出。
- `scripts/build-release.mjs` 负责构建四个部署目标并收集后端生产依赖；产物放在被忽略的
  `.scratch/releases/kit-*`，不把 `.env` 或本地数据库纳入发布产物。
- `scripts/kit/` 承载组件复制与组件目录命令：`kit:add`、`catalog:list`，以及
  图标生成 `gen:icons`（源 SVG/PNG 放 `scripts/kit/icons/`、`scripts/kit/file-icons/`，
  源文件不入库，缺失源从生成物反提；生成 React 与 Vue 图标组件）。
  它不是 workspace 包，不发布 npm，也不提供独立 bin；外部可分发 CLI 的
  决策见 ADR-0022。在仓库根目录运行 `pnpm kit:add <component> --dir <project>`，
  将 React 组件源码复制到已有项目。加上 `--framework vue` 可复制 Vue 组件及其依赖。

## AGENTS.md 的组织与维护

| 位置 | 范围与责任 |
| --- | --- |
| 根 `AGENTS.md` | 全仓入口、权威顺序、目录导航、执行红线及共同工作规则 |
| `apps/*/AGENTS.md` | 应用职责、局部边界、修改步骤与验收入口 |
| `packages/*/AGENTS.md` | 包的状态/数据所有权、公开面、依赖方向与合同验证 |
| `scripts/skills/AGENTS.md` | 开发 Skill 人工源、生成、校验与分发链路，包含对生成物的维护约束 |

局部文件统一按「职责与入口 → 不变量 → 修改步骤 → 验收」组织，引用根规则和有关权威文档。
不复制完整页面规格、版本/页数快照或逐次迁移记录；产品合同进入接口/协议/架构，源码放置进入本文，
长期上游证据进入 research，难以撤销的决定进入 ADR。既有保护用户流程的规则不能只因缩短篇幅删除，
应保留不变量或指向实际拥有该合同的文档及测试。

修改目录、公开入口、命令、组件栈或确认例外时，同时核对根文件、局部文件和拥有规则的权威文档。
已标记替代的 ADR 正文仅作背景，不据此恢复旧入口；Turborepo/Next 自动维护块保留原文，
不能因整理而删去版本文档读取要求。生成资产不新增平行人工规则源。

## 包内

```
packages/<name>/
  src/            源码；公开入口见 package exports（SDK 按功能设置）
  src/protocol/generated/  自动生成的 OpenAPI 类型，不手改、不写测试
  tests/          跨模块测试与 fixture；单文件单测与源码同目录 <name>.test.ts
  AGENTS.md       职责与入口 + 不变量 + 修改步骤 + 验收
  package.json    private: true（开源前）+ publishConfig（开源后直接发）
  tsconfig.json   extends ../../tsconfig.base.json
  tsup.config.ts  需要产 dist 的包（sdk/chat-ui/eval）
```

- 文件名与目录名一律 **kebab-case**；导出符号 camelCase / PascalCase。
- 一个文件一个主要职责；生产源码 > 800 行、测试 > 1000 行时按变化原因拆分。
- 测试与被测源码同目录（`foo.ts` ↔ `foo.test.ts`）；需要 fixture 或多模块协同时放
  `tests/`，fixture 放 `tests/fixtures/`（入库前必须脱敏，见 `apps/server/AGENTS.md`）。
- Server 的 `src/controller/` 提供 HTTP 接口，`src/service/` 组织用例并读写实体，跨域共用的业务类归 `service/shared/`。
  Controller 按入口分为 `admin/` 和 `staff/`，按业务域注入对应的 Service 类。
  管理端 Controller 的文件名使用 `admin-` 前缀，类名使用 `Admin` 前缀。`controller/meta.ts` 提供公开端点。
  `src/http/` 承载共享请求管线、路由装饰器、SSE 和 OpenAPI 生成。
  管理端用例放在 `service/admin/`，员工端用例放在 `service/staff/`，目录内按业务域组织。
  `service/shared/` 放共用的业务服务类和状态类，例如会话运行时、用量结算与确认闸门。
  `src/service/` 下的文件仅以类作为运行时导出。用例专属的校验、计算和映射写成所属 Service 的私有实例方法；跨业务域共用的规则由 `service/shared/` 中对应的类提供。
  `src/entity/tables/` 存放手写的 TypeORM 装饰器实体，每张业务表一个类。`src/entity/` 从装饰器派生当前结构，并将实体映射到所选数据库。
  数据库适配和空库建表放在 `src/store/`，`metadata/` 提供方言映射和物理结构校验，`migrations/` 维护旧库升级和版本生成工具，`src/gateway/bailian/` 和 `src/gateway/mock/` 分别实现真实与离线 Provider，共用的协议转换放在 `src/gateway/shared/`。
  Nest 应用、Controller 注册和依赖装配放在 `src/module/`。
  注入令牌、签名、UTC 日期和事件缓存等内部技术组件放在 `src/utils/`。
- Chat UI 的独立组件放 `packages/chat-ui/src/components/<component>/`，执行过程组件放
  `components/process/<component>/`；每个目录包含 `index.tsx`（纯逻辑或聚合入口用 `index.ts`）、
  中文 `README.md` 和已有单测。复合组件的静态子组件与私有辅助逻辑随主组件维护；
  `chrome`、`plaza`、`states`、`toast`、`tool-approval` 保留为兼容 copy-in 的重导出入口。
  `src/index.ts` 维护公开导出，`registry.json` 的 file/deps 与复制后相对导入同步调整。
- 需要真实凭据的脚本放 `apps/server/tests/live/`（`smoke` / `record` / `cleanup`）：
  默认跳过，`KIT_LIVE=1` 才跑；`record.ts` 只读，不创建/修改/删除远端资源。
- `src/internal/` 表示包内私有实现，不得从 barrel 导出；跨包只能走声明的公开功能入口。
  `@openagentkit/sdk/providers/bailian` 是原始百炼后端接入入口，其他功能入口不导入
  其上游 SDK 运行时转换依赖。SDK 不保留根入口、`/adapters/react`、`/react`、`/request/stream` 或 `/bailian`。
- SDK 按下表归属功能，源码与导入入口一致（ADR-0026）。功能 hooks 位于该模块的 `hooks/`，
  通用订阅、生命周期、查询工具与屏幕判断放 `src/hooks/`；Kit Context 与 Client 解析放
  `src/providers/kit/react/`。不保留顶层 `src/react/`，不集中导出功能 hooks。

| SDK 源码目录 | 责任 | 公开入口（省略 `@openagentkit/sdk`） |
| --- | --- | --- |
| `chat/` | Controller、Store、重连、子线程、首次发送 Composer | `/chat`、`/chat/hooks` |
| `sessions/` | 会话目录、分页、搜索、详情、操作与独立目录读取 | `/sessions`、`/sessions/hooks` |
| `files/` | 上传、扫描、取消、产物类型与操作 | `/files`、`/files/hooks` |
| `agents/hooks/` | Agent 目录、广场、资源查询 hooks，复用 Client | `/agents/hooks` |
| `usage/` | 用量、额度申请与恢复 | `/usage`、`/usage/hooks` |
| `auth/` | 成员认证、身份隔离、登录态存储 | `/auth`、`/auth/hooks` |
| `messages/` | 消息类型与纯展示转换 | `/messages` |
| `request/` | HTTP 请求，调用独立 Stream 模块读取 SSE | `/request` |
| `stream/` | SSE 字节解码与分帧，取消与 reader 释放 | `/stream` |
| `providers/` | 后端合同和请求映射；Kit、标准事件、百炼适配 | `/providers`、`/providers/kit`、`/providers/session-events`、`/providers/bailian` |
| `protocol/` | DTO、Schema、事件与协议帧 | `/protocol` |
| `config/`、`state.ts` | 宿主配置、通用调用状态 | `/config`、`/state` |
| `hooks/` | 通用订阅、生命周期、查询工具与屏幕判断 | `/hooks`：仅 `useIsMobile`；其他工具内部使用 |
| `providers/kit/react/` | Kit Context、Client 解析 | `/providers/kit/react`：仅 `KitProvider`、`useKitClient`、`useKitContext` |

- Stream 与 Request 为并列功能目录：Request 复用 Stream，Stream 不反向依赖 HTTP 请求。
  其他功能保持原有运行时依赖方向：Provider 不依赖会话
  工作流或 React；Chat 核心不反向依赖 Composer。`sessions/load-directory.ts` 只依赖
  协议与内部取消工具，Client 直接引用此叶子模块，不引用 sessions 的聚合入口。
- React 仅允许位于六个功能的 `hooks/`、通用 `hooks/` 与 `providers/kit/react/`。
  通用 hooks 的仓库内依赖仅限自身、`state.ts`、`protocol/` 和 `internal/`；Kit React 接入
  仅依赖 Kit 自身，不引入其他 Provider 或功能流程。数据入口不反向导入上述 React 模块。
- `messages/` 的 `transformSessionEvent` 只做纯转换，不依赖 Chat、网络或 SDK 运行时。
  Provider 定义转换策略，Chat 的 projection 按快照调用，Store 持有结果与乐观 overlay。
- `providers/kit/transport.ts` 放 Kit 协议传输，`providers/http-operation.ts` 共用请求构造、
  响应映射与取消执行；`state.ts` 共用查询代次、单飞和快照订阅，不新建并行实现。
- package exports、tsup 入口与 Skill API 模块表必须一致；根聚合文件与旧目录不作为兼容层保留。
  单模块测试随实现移动，跨功能合同测试放 `packages/sdk/tests/`。
- Web 的 `src/lib/backend.ts` 配置公开 Client operations；`src/lib/chat-backend.ts` 只填写示例后端的路径、协议头与响应映射，交给公开
  `createSessionEventChatProvider`；聊天页显式注入 Provider。它不重新实现流解析或消息累加。

- `protocol/project.ts` 与 `protocol/debug.ts` 放共享管理端 DTO；console `src/lib/admin/` 的
  `client.ts`、`member-usage.ts`、`operation.ts` 放 Kit 管理请求、成员用量与 Operation 恢复，
  业务合同测试随源码放置。该目录 hooks 只订阅和管理生命周期；通用状态测试位于 SDK
  `src/state.test.ts`，前后端通过 SDK 公开入口消费共享能力。
- console `features/navigation/console-route.ts` 定义页面路径与可恢复参数，`console-router.tsx`
  管理 Browser History、导航锁定与退出确认；`features/members/member-usage-route.tsx` 根据路由 ID
  读取成员资料并装配用量页。浏览器导航验收放 `apps/web/e2e/console-routes.spec.ts`。
- console `features/preset-packs/preset-pack-selection.tsx` 提供创建页导入抽屉的选择内容，首个智能体模块复用
  `features/catalog/use-remote-agents.ts` 查询完整远端 Agent，浏览器内每页展示 10 条；不读取本地模版或创建资源。
  `preset-pack-session-resources.tsx` 按类型分组展示单选 Agent 的运行时资源，`preset-pack-resource-groups.ts`
  负责同类型按资源 ID 跨会话去重及挂载信息合并；页面不展示会话。DTO 位于 protocol `preset-packs.ts`，
  server `controller/admin/admin-preset-packs.ts` 提供预览、保存和查询入口，`gateway/bailian/sdk-preset-pack-resources.ts` 承载 SDK 分页与限并发读取，
  `gateway/shared/preset-pack-resources.ts` 统一引用白名单投影与去重；Mock 投影独立于已有的大型模拟消息生成器。
  `service/admin/catalog/preset-packs.ts` 核验当前选择，在预览时只读，并通过实体访问已保存的预设包；
  `create-template-page.tsx` 初始展示导入或从零创建的方式选择，选择后挂载既有编辑器，并保留已导入的内存草稿；`template-draft.ts` 负责回填映射。
  `template-preset-picker.tsx` 在创建页抽屉中使用 `PresetPackSelection` 的远端列表和资源多选，并处理替换确认；不提供独立导入页面。
  `template-agent-runtime-resources.tsx` 负责基础配置选中远端 Agent 后的检测提示及资源选择抽屉，
  与页头导入共用 `preset-pack-session-resources.tsx` 的查询和 `PresetPackResourceSelection`，不重建基础配置。
  资源选择组件提供可选操作区与反馈区挂载容器，将基础配置的使用按钮和失败提示显示在 Drawer footer，继续由同一组件管理禁用、提交及回填。
  `template-agent-detail-drawer.tsx` 在查看详情时预读资源，经列表和选择器的确认回调传递有效结果，确认后不重复查询。
  `preset-pack-resource-detail-drawer.tsx` 负责单个运行时资源的只读配置预览及确认选择，通过资源行点击或键盘激活打开，列表不提供查看操作按钮或直接勾选；
  复用环境、密钥库详情视图及记忆条目组件，文件仅读取现有目录元数据，不新增后端操作。
  `preset-pack-memory-configuration.ts` 在条目不可完整读取时核验原库目录并返回摘要，保护仅复用引用的选择路径；
  同目录测试覆盖完整预览、摘要降级、原库不可用及取消读取。
  `preset-pack-resource-selection.ts` 统一环境单选替换及其他类型多选上限，复用创建页数量常量；同目录测试保护替换、取消、去重及数量边界。
  `template-draft.ts` 的关联映射保护已有资源编辑、按 ID 补充及合并约束；对应业务不变量测试位于 `template-draft.test.ts`。
- console `features/operations/operations-page.tsx` 展示操作审计；server `controller/admin/admin-audit.ts` 经
  `service/shared/audit.ts` 提供分页查询，合同为 protocol `api.ts` 中的 `AuditLogView` / `AuditLogsPage`。
  智能体操作审计和浏览器验收分别放 `apps/server/tests/audit.test.ts` 与 `apps/web/e2e/operation-logs.spec.ts`。
- `protocol/groups.ts` 放本地用户组与管理端成员摘要合同；server `controller/admin/admin-groups.ts`、
  `service/admin/member/groups.ts` 分别负责 HTTP 接口和组关系维护。组服务校验确认、写入审计，并在事务内更新成员关系。
  Console 的成员管理通过 `features/members/member-groups-page.tsx` 提供建组和组员维护。旧用户组路径由
  `features/navigation/console-route.ts` 归一到成员列表。组员变更和员工授权的联动回归放在
  `apps/web/e2e/agent-access.experience.spec.ts`，旧链接兼容见 `apps/web/e2e/member-groups-removal.spec.ts`。
- `protocol/resource-drafts.ts` 定义一次性资源批次及最小回执；server 的
  `service/admin/resource-draft/resource-drafts.ts`、`controller/admin/admin-resource-drafts.ts` 管理所有权、发布恢复及生命周期，
  `service/admin/resource-draft/draft-resources.ts` 管理批次内资源，`service/admin/resource-draft/recovery/` 管理成功证明、回执恢复与批次清理。
  `service/admin/resource-draft/uploads/` 负责文件和 Skill 暂存、路径校验及素材哈希复核。
  `gateway/shared/resource-draft/` 负责 YAML 声明、SDK state 与发布计划；实际执行分别由百炼适配器与 `gateway/mock/mock-yaml-draft.ts` 提供。console 的
  `template-resource-draft.tsx` / `use-template-draft-project.ts` 供资源创建和发布流程共用批次。
  `template-resource-draft-owner.ts` 管理页面对批次的所有权、退出/迟到创建清理及跨标签页互斥；
  发布结果未知的批次仍交由原发布恢复流程处理。
- `protocol/templates.ts` 放已保存模版合同；server 的 `controller/admin/admin-templates.ts`、`service/admin/catalog/templates.ts`、
  `service/shared/templates.ts` 分别处理接口、资源复核与审计、共用的版本及目录关联。console `features/templates/`
  包含新建/编辑两步向导、保存与列表/详情，浏览器流程由 `apps/web/e2e/template-*.spec.ts` 保护。
  `template-configuration-fields.ts` 统一创建预览与管理列表的基础配置展示合同；`template-list-configuration.tsx`
  负责当前页配置去重读取、名称补齐、失败重试与表格字段，复用既有客户端和查询 hooks，不新增列表 Provider 聚合接口。
  `template-editor-page.tsx` 是创建与编辑的共享表单和资源批次入口，两个页面仅负责空白初始化或读取最新快照；
  `template-save-action.tsx` 串联配置与预览步骤、资源发布/解析及保存名称表单；`template-wizard-steps.tsx` 提供步骤导航，预览复用 `template-debug-preview.tsx` 并按运行时绑定管理会话；
  `template-local-resources.tsx` 聚合持久本地声明、新建结果和完整发布绑定，`template-resource-candidates.ts` 按真实 ID 合并本地/云端候选；
  五类资源新建成功自动选择并同步配置摘要，本地引用通过独立元数据保留项目与声明身份；
  `template-publish-resources.ts` 组织待发布资源清单与中文类型/操作，普通 noop 不展示，危险项保留；
  `use-template-publish.ts` 在资源无变更且计划复核通过时直接继续保存，有变更时审阅清单并显式确认发布；
  `use-template-resource-resolution.ts` 在发布成功或确认无需资源变更后读取完整绑定，原子更新全部候选及草稿，失败后只读重试；
  `protocol/project-resource-bindings.ts` 定义完整绑定列表与严格解析合同，`controller/admin/admin-draft-resource-bindings.ts` 与
  `gateway/shared/resource-draft/yaml-draft-publish.ts` 经独立批次资源服务精确读取 SDK state 的 ID/Agent 版本，不访问凭据。
  `template-agent-list.tsx` 默认选取远端 Agent 列表中的具体版本；`template-agent-version-picker.tsx`
  经 console 管理端 client 与查询 hook 按需读取历史版本，缺失默认版本时自动查询并取最大正整数；
  `template-agent-version-history.tsx` 在选择抽屉中展示版本时间线并查询展开版本的配置；
  `agent-version-configuration.ts` 适配历史配置展示形状，`agent-version-configuration-view.tsx`
  负责只读模型/工具/MCP 卡片与技能标签，
  `gateway/bailian/agent-version-detail.ts` 负责白名单配置投影与脱敏，浏览器不接收 Provider 原始属性；
  `template-agent-multiagent-fields.tsx` 负责协调模式开关与已有子 Agent 搜索多选；
  `gateway/shared/agent-multiagent.ts` 仅投影名册与协调模式标记，无损转换受支持的远端成员身份。
  `gateway/bailian/sdk-agent-skill-names.ts` 通过公开 SDK 按技能引用补齐名称，结果仍经过上述脱敏投影；
  `template-environment-detail-drawer.tsx` 按打开时查询环境详情，`environment-detail-view.tsx`
  负责概览、云端预装包和脱敏元数据的展示，确认选择由调用方处理；
  `template-environment-configuration.tsx` 提供默认展开的环境表单和配置导入抽屉，
  `template-environment-form.tsx` 复用 `environment-create-fields.tsx`，其中 `environment-networking-fields.tsx`
  编辑访问模式、可选服务访问开关和主机列表，通过批次资源 API 保存 YAML 声明；
  `template-environment-form-draft.ts` 负责表单与声明转换、变更比较和复制边界，
  `use-template-environment-detail.ts` 统一读取远端详情或本地声明；下一步统一准备 Agent 和环境，
  未修改复用原资源，修改远端配置保存副本，本地未发布配置按原声明 ID 更新；
  `template-upload-dropzone.tsx` 为文件与 Skill 提供点击/键盘/拖拽选择；`template-file-dropzone.tsx`
  负责单文件选择校验；`template-file-configuration.tsx` 展示默认文件表单，
  `template-file-picker.tsx` 将可搜索列表放入导入抽屉，`template-file-draft.ts` 管理内容替换和路径保留；
  `use-template-file-form.ts` 与 `template-file-upload-owner.ts` 在下一步通过既有文件接口暂存、预览并保存变化项，
  未改动的云端文件复用原引用，未提交暂存由页面清理，已提交声明由资源批次管理；
  `template-memory-configuration.tsx` 展示记忆库默认表单，`template-memory-picker.tsx` 提供配置导入抽屉，
  `template-memory-draft.ts` 区分新库元数据与挂载权限/说明；`use-template-memory-form.ts` 在下一步
  顺序保存新库并逐项回填已成功引用；导入后名称、描述与条目未变时复用原库，修改后新建副本；
  `template-saved-resources.tsx` 只读补齐模版详情的基础配置、环境和记忆内容，复用既有资源查询 hooks；
  `template-memory-entry-list.tsx` 为创建页与详情共用条目路径/正文展示，详情不传编辑操作；
  `template-memory-entries.tsx` 管理条目列表和编辑弹窗；`sdk-memory-store-configuration.ts` 经公开 SDK 完整读取远端条目，
  `memory-store-configuration.ts` 统一投影和复制限制，本地配置接口读取已解析条目。新批次的初始化正文保存在 YAML，SDK 按字面量校验并在显式确认后初始化；
  `template-vault-configuration.tsx` 默认展示密钥库表单，`template-vault-picker.tsx` 承载可搜索导入列表；
  `template-vault-draft.ts` 管理新库输入、导入基线和变更比较，`use-template-vault-form.ts` 在下一步逐项保存本地声明，
  每项成功立即移除页面密钥输入，部分失败重试不重复创建已成功项；未修改复用原库，修改后新建副本，原库不变；
  `template-vault-detail-drawer.tsx` 提供 `useTemplateVaultDetail`：配置页导入后加载可编辑基线，候选列表通过只读抽屉按需查看；
  读取远端详情或待发布声明，只展示密钥名称、变量名和生效域名；
  `gateway/bailian/sdk-vaults.ts` 通过 SDK 公开 runtime 查询并投影密钥元数据，`controller/admin/admin-vaults.ts` 提供管理端详情路由；
  `template-vault-credentials.tsx` 管理待添加密钥列表，`template-vault-credential-dialog.tsx` 提供名称、变量值和生效域名的嵌套编辑弹窗；
  `gateway/shared/resource-draft/yaml-draft-document.ts` 将显式 MA 配置传给 SDK，Vault 随机引用只在本批内存 Map 解析，不写全局环境；
  `template-agent-form.tsx` 收集 Agent 配置，`template-agent-model-picker.tsx` 复用表单下拉选择模型，
  `managed-agent-models.ts` 保存用户要求的实际目录固定快照；`template-agent-capability-picker.tsx` 按需查询并多选 Skill/MCP 引用，
  在「我的 Skill」中合并本地共享声明与云端自定义 Skill，保留各自引用形状和失败恢复；
  `template-skill-upload-dialog.tsx` 先选择单个 Skill 文件并展示卡片，确认后复用项目上传队列保存共享 Skill，
  将返回的共享声明交给能力选择区自动合并已选引用，再刷新父表单 revision，不创建远端资源；
  `controller/admin/admin-remote-skills.ts`、`service/admin/provider-admin.ts` 与 `gateway/bailian/sdk-remote-skills.ts` 通过公开 SDK 读取云端 Skill 安全摘要，
  `DraftResourceService` 在保存前复核 Skill 来源和固定版本，不读取 Skill 正文或触发远端写操作；`controller/admin/admin-draft-agents.ts` 经独立批次资源服务
  将新批次分派到 `yaml-draft-gateway.ts`；YAML 批次通过独立的 draft-resources service 和 yaml-draft-gateway 处理声明、确认和发布。
- console 已移除旧 `features/project/` 工作台页面，仍使用的文件与 Skill 暂存队列放在
  `features/templates/use-project-uploads.ts`；server 的 YAML gateway 适配 SDK 公开对象接口，`service/admin/resource-draft/draft-resources.ts` 管确认/审计/并发，
  `service/admin/debug.ts` 与 `controller/admin/admin-debug.ts` 管调试用途和主体归属。

## Skill 源与生成物

Skill 不是 workspace 包，也不参与应用运行时依赖。人工源位于 `scripts/skills/src/`。
共用复制说明和安装脚本分别位于 `scripts/skills/copy-in.md` 与 `scripts/kit/skill-install.mjs`。
最终目录由生成器写入 `assets/skills/`：

```
scripts/skills/
  src/<skill-name>/
    metadata.json   name / description
    skill.md        SKILL.md 正文
    catalog.json    API Skill 的公开接口索引
    references/     按需提供中文行为说明
    examples/       按需提供 TS、TSX 或 Vue 单文件示例，参与类型检查并同步到文档站
  generate.mjs      生成、校验与 API 模型入口
  pack.mjs          确定性离线打包
  tests/            生成、链接、打包与浏览器边界测试
  tsconfig.json     示例类型检查

assets/skills/
  <skill-name>/     生成的最终 Skill，包含 SKILL.md 和按需生成的 references/、examples/、scripts/
  dist/             离线 tgz 产物（gitignore）
```

- `kit-components` 覆盖 `kit-chat-ui` 全部公开组件、静态子组件与兼容别名；以公开 barrel
  为范围依据，不能只检查 registry 顶层项。内部实现组件不进入公开 API。
- `use-kit-chat` 指导 Hook 与生命周期；`kit-chat-provider` 指导默认及自建百炼后端合同。
  三者共用现有公开类型，不复制协议实现、不引入第二套事件模型。
- `kit-database` 指导 Kit Server 接入 SQLite、MySQL 和 PostgreSQL，依据服务端配置与迁移合同。
- `kit-keycloak` 指导 Kit Server 接入员工和 Console 的 Keycloak OIDC，依据服务端认证与成员绑定合同。
- `kit-computenest` 指导通过 `aliyun` CLI 与阿里云计算巢私有化部署完整套件（含 ROS 模板与自动化脚本）。
- Skill 正文、参考、元数据、示例注释与示例界面文案使用中文；Skill ID、文件名、API
  标识符和协议值沿用公开合同。
- `pnpm gen:skills` 从 `scripts/skills/src/` 及共享 copy-in 脚本和说明生成 `assets/skills/`、
  API 参考与 MDX 示例；`pnpm check:skills` 只检查。生成区不手改。
- `pnpm pack:skills` 为含 TypeScript 示例的开发 Skill 附上 UI registry、组件源码、主题、SDK 源码和可复制的示例。
  配置类 Skill 随单独的离线包、合并包和文档站下载目录分发。
  脚本按需复制组件及示例，生成指向 `src/sdk/` 公开入口的相对路径，交给目标应用构建。
  源码资产只进入离线包和文档站下载目录，在各自的包内维护。
- `pnpm typecheck:skills` 编译示例，`pnpm test:skills` 检查生成漂移、链接、
  独立离线包和浏览器依赖边界。语义说明与 API 结构分别维护并共同校验。
- 文档站入口为 `apps/storybook/content/docs/skill/index.mdx`，保留 `/docs/skill/` URL。
  下载文件由构建准备到 `apps/storybook/public/skills/`，不提交这些复制件或压缩包。
  离线包保留当前生成文件的实际修改时间；storybook 的 build 禁用 Turbo 缓存，避免只修改文件
  时间或更换 checkout 后复用旧时间戳的归档。
- SDK 栏目与 Skill 栏目的代码标记块均引用上述 `examples/`；公开入口重导出的同一类型
  按 TypeScript 符号身份去重，参考优先列出其主入口，不按同名猜测两个合同相同。

## app 内

- `apps/server/scripts/dev.mjs` 管理开发环境的 Kit Server 入口和可选的本地 Keycloak 子进程。
  `keycloak-runtime.mjs` 下载并校验本地发行包，`keycloak-dev.mjs` 创建缺失的 Realm 和客户端。
  本地运行时及数据库放在 Git 忽略的目录，配置见[服务端 README](../apps/server/README.md)。
- JDK 11 与 Node SDK 的跨进程验收 PoC 位于 [apps/server/tests/java-sdk-poc/](../apps/server/tests/java-sdk-poc/README.md)，
  通过独立 Maven 工程和验收脚本显式运行。工具链、构建产物与实测证据放在 `.scratch/java-sdk-poc/`。
- 体验页品牌由 console 的 `features/branding/` 经管理端品牌接口维护；server 的
  `service/shared/branding.ts` 保存名称、Logo 配置与上传文件，并负责公开投影和审计，
  `controller/admin/admin-branding.ts` 提供管理端修改入口，`controller/meta.ts` 提供公开图片响应。
  Web 的 `lib/branding.ts` 按运行时 API base 拼接上传地址并保留路径前缀。
- `features/chat/experience-sender.tsx` 组合 Sender 与 Suggestion 的技能选择；资源面板保留在
  `features/chat/aside-panel.tsx`。SDK 的 `agents/hooks/use-agent-resources.ts` 从同一次详情请求
  投影工具、技能、MCP 与可选 `memory_stores`，不恢复 Web 私有查询 hook。

```
apps/web|console/
  src/features/<feature>/   按业务特性组织（页面 + 局部组件 + 局部 hook）
  src/lib/                  app 级工具与 API 客户端装配（不放进 packages 的东西）
  src/app.tsx / main.tsx    入口与路由
  index.html                Vite 入口
```

管理端页面按 `docs/interfaces.md` 的控制面 op 分组，一个 op 家族一个 feature 目录。

本地成员管理在 `apps/console/src/features/members/`；对应 server 的 `controller/admin/admin-members.ts`、
`service/admin/member/members.ts` 与 `service/shared/member-directory.ts`。密码派生只在服务端实现，API DTO 在
`@openagentkit/sdk/protocol`，不引入 UI 组件库依赖。
旧管理主体迁移入口位于成员管理页，由 `features/members/legacy-admin-ownership-action.tsx` 负责预览和确认。

成员用量 DTO 在 `packages/sdk/src/protocol/session-usage.ts`；Gateway 的 `session-usage.ts`
只做 Provider 详情白名单映射。server 的 `service/shared/member-usage.ts` 调度全量分批采集，
`service/shared/usage/session-usage-snapshot.ts` 保存累计快照；`service/shared/session/session-deletion.ts` 与
`session-mutations.ts` 协调删除前停止、采集与并发写入，由会话删除服务保存删除阶段。新增 API 仍属于 `controller/admin/admin-members.ts`，管理端详情位于原 `features/members/`。
Provider HTTP 合同测试放 server/tests，跨 Service 的归属、分页、删除恢复回归同层
验证；UI 测试不重复原始字段映射。

成员管理客户端与无框架用量 Controller 位于 `apps/console/src/lib/admin/`；
console `src/lib/admin/use-member-usage.ts` 只订阅 Controller 并管理生命周期。

月度限额 DTO 在 `packages/sdk/src/protocol/usage-limits.ts`。Server 的
`controller/admin/admin-usage-limits.ts` 提供管理接口，`controller/staff/usage-limits.ts` 提供员工查询。
`service/shared/usage/usage-limits.ts` 负责发送检查，`service/shared/usage/usage-accounting.ts` 负责数值增量持久化。
管理端入口位于 `apps/console/src/features/usage/`，体验端额度与恢复提示位于
`apps/web/src/features/usage/`；双方经 SDK client / React adapters 访问同一合同。

成员认证在 server 的 `controller/staff/member-auth.ts` 和 `service/shared/member-auth.ts`。登录会话由 Service 读写；`utils/passwords.ts` 负责密码派生与验证，
`http/auth-stream.ts` 负责已建立 SSE 的撤销 / 到期。文件归属在
`service/shared/session/files.ts` 通过实体记录和校验，文件字节保存在 Provider。
Server 在 `service/shared/auth-sources.ts` 按部署配置固定注册密码源和可选的 Keycloak 源。
每个 Server 实例持有自己的 `AuthSourceRegistry`。独立实现可在服务装配时调用
`registry.register(ProviderClass, instance)`，用 `registry.get(ProviderClass)` 取得同一实例。
构造器不可重复注册，注册本身不新增登录入口、角色权限或存储值。员工与管理端均沿用原有授权检查。
`password-provider.ts` 管理密码校验、派生和共享限流，`keycloak-provider.ts` 管理验签和资料读取，
`login-policy.ts` 按账号类型检查密码开关和组准入。企业自有和 Kit 自带 Keycloak 使用相同入口。
`service/shared/oidc-auth.ts` 管理绑定及企业登录兑换。客户端 ID 限制令牌来源，
绑定按 issuer、sub 和账号类型识别，同一 issuer 下每个账号最多一个绑定，切换客户端不重建绑定。

`service/shared/confidential-oidc.ts` 处理机密客户端的服务端 PKCE 和短期登录记录。SDK 的
`auth/` 管理成员会话与固定身份 Client，`auth/hooks/` 绑定生命周期。Web 的
`features/auth/` 负责表单、前台活动及标签页同步；Keycloak 适配器负责授权跳转与回调。

体验页两级会话目录合同在 `packages/sdk/src/protocol/session-directory.ts`；server 的
`controller/staff/session-directory.ts` 提供本人会话入口，`service/staff/kit-sessions.ts` 处理目录搜索与归属，
`service/shared/session/session-index.ts` 执行索引分页，`service/shared/session/sessions.ts` 负责状态对账。SDK 的 `sessions/load-directory.ts` 编排逐组翻页、
取消与排序；web 侧栏不使用完整读取，SDK `sessions/session-directory.ts` 枚举智能体并管理分组缓存。
`sessions/session-pages.ts` 统一管理各组及全局最近的十条分页、取消、去重与失败重试，
`sessions/hooks/` 负责订阅与生命周期；`features/layout/session-sidebar.tsx` 把分组展开懒加载、
最近会话、高亮归属与行内编辑等目录 props 接到 kit-chat-ui 的 `SessionSidebar`，侧栏只编排展示。

体验页 `lib/format-token-count.ts` 统一每日/月度卡片、热力图和超限提示的 Token 数量缩写及
完整数值提示，不参与计量与准入判断；边界及舍入合同由同目录测试保护。
`lib/beijing-time.ts` 统一用户端绝对时间的北京时间转换与服务端聚合日起点展示；
同目录测试覆盖跨日、跨年与无效时间，浏览器在其他时区验证输出仍固定为北京时间。

## 不放这里的东西

- 临时探针、截图、个人计划 → `.scratch/`（已 gitignore）
- 上游调研结论 → `docs/research/`
- 验收实测输出 → PR 描述或 CI artifact，不随仓库提交
- 凭据、`.env`、`.data/`、`*.sqlite` → 已 gitignore，任何情况下不入库
