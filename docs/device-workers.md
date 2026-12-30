# 在 Kit 中授权后台设备

设备可以从自己的网络向 Kit Server 主动发起 HTTPS 请求。服务器把用户在设备会话中提交的任务交给百炼 MA，
核对 `run_local_agent` 的提议，再把作业放入目标设备的队列。选定的设备暂时离线时，另一台在线设备不能代领。

现有「本地工具」授权只对当前页面有效。后台设备需要单独配对。设备端无需百炼 API Key，设备间不需要连接。
默认不开启服务，不会读取 MA 接力的配置、配对、账本或钉钉登录态。

## 启用

部署时带上 [device-server](../packages/device-server/README.md)。默认或 `off` 均可不安装可选包。
开启时使用独立目录，首次启动升级到 SQLite v4。切换前先备份，避免与旧实例共用同一队列。
通过 `createApp(config, extensions, { deviceRouting, deviceApplication })` 可在同一 Kit 实例安装受信应用。
仅提供 `deviceRouting` 仍可使用原来的 15 个操作。没有注入应用时不提供应用动作、设备应用交换和偏好设置。
0.5.0 起 Worker 连续运行时允许宿主提供 `application` 回调，独立于设备任务执行链。
该回调只获得设备标识、停止信号和连接到同一站点的 `exchange`。必须由服务端受信应用单独批准设备。
普通配对、执行权限和打开网页均不会启用它。凭据与终端登录信息由本机持有。

1. 在测试空间准备独立的执行 Agent。使用 `@openagentkit/device-sdk` 的 `localAgentFunction()` 生成唯一的 Function 声明，
   按发布计划检查并确认版本，不要添加内置工具、MCP、Skill 或多智能体。将这个版本接入 Kit 目录并授权给测试成员。
   普通页面会话的本机工具授权不能用于后台设备派单。
2. 在独立 Kit Server 实例设置 `KIT_DEVICE_WORKER_DIR`，指向服务账号独占、可持久化的目录。通过 HTTPS
   暴露 Kit 服务。仅本机开发允许使用回环 HTTP。不要让不同的实例用各自的侧库同时管理同一批设备。
3. 从受信 Node 宿主使用[设备成员客户端](#成员端接入)创建一次性邀请，核对设备名、项目别名、允许的执行器、
   默认执行器和写入权限。下方示例只需授权 `codex` 只读访问。配对码有效期 5 分钟，仅使用一次。
4. 在目标设备上准备一个只含可共享测试文件的目录。启动已配置驱动的独立 Worker，或使用下方的 Codex 示例。
   示例命令首次从标准输入读取配对码，后续启动省略 `--pair`。配对码不能写入启动脚本、命令行参数或日志。
5. 通过 `listDevices()` 核实心跳和执行器就绪。选择独立的执行 Agent，创建会话并提交任务。查看设备作业和原会话答复。
   取消、撤权、断线后按原作业核对。例行清理时先撤销设备授权，再移除测试实例的私有数据。

### 成员端接入

使用版本锁定的 [`@openagentkit/device-sdk` 0.8.0](../packages/device-sdk/README.md)，通过离线包交接。
成员客户端仅用于受信任的 Node 应用。宿主负责提供交互入口和保护登录信息，设备只接收一次性配对码。
以下片段假定 `baseUrl`、成员账号与密码由宿主安全提供，`presentOnce` 只向本人显示配对信息，不记录日志。

```ts
import { createDeviceClient } from "@openagentkit/device-sdk/client";

const member = createDeviceClient({ baseUrl });
await member.login({ username, password });
try {
  const invite = await member.inviteDevice({
    name: "book", project: "demo", agents: ["codex"], defaultAgent: "codex", write: false,
  });
  await presentOnce(invite);
} finally {
  await member.logout();
}
```

配对后，以同一成员身份调用 `listAgents()` 选取已授权的执行 Agent。用 `listSessions(slug)` 查找可用会话，
也可使用 `createSession(slug)` 创建会话。然后调用 `submitDeviceJob({ sessionId, clientMessageId, text, deviceId })`。
每个新任务使用唯一的
`clientMessageId`，提交成功只代表 MA 已受理该轮。通过 `listDeviceJobs(sessionId)` 核实设备和作业，
通过 `sessionMessages(sessionId)` 核对会话答复。回执不确定时先查询，不能换 ID 重发。

### 受信应用直派

设备 SDK 0.6.0 和 device-server 0.2.0 支持应用在启动时按成员和工作空间调用 `host.bindDirect(authority)`。仅服务器持有该入口。应用先持久化请求，再用稳定的请求 ID 调用返回的提交函数。第二个参数传 `true` 只查询受理状态。设备和网页沿用配对、领取、审批、取消和回执接口。

应用通过 `read` 提供冻结的任务，通过 `active` 同步核对原轮和取消状态。Kit 校验原配对、项目、执行器和写权限，队列只保存摘要。应用的 `save` 必须按请求 ID 幂等提交相同结果，`result` 负责回读。重启时重新绑定同一账本。标为 `direct_` 的会话键用于业务链归属，禁止调用 Provider 会话接口续接。

只有双方均声明支持规划时才会分配规划任务。规划器与任务驱动独立，规划任务禁止写入、指定文件和续接。模型的建议仍需业务侧核对候选。设备端没有规划能力时拒绝该作业。

### 用 Codex 示例验证配对

本机需有 Node.js 24.11 及以上版本和已就绪的 Codex CLI。示例仅在设备 SDK 的 `examples/` 中提供，
在源码仓库根目录单独构建。把示例中的 HTTPS 来源、私有状态目录和隔离工作目录换成自己的值。

```bash
pnpm --filter @openagentkit/device-sdk build
pnpm --filter @openagentkit/device-sdk build:example
node packages/device-sdk/examples/dist/device-worker-example.mjs --url https://kit.example.com \
  --state /path/to/private-state --workspace /path/to/demo --allow-read-tasks --pair
```

`--allow-read-tasks` 限定在一份至多 16 KiB 的 UTF-8 文本或一层目录清单上做只读分析。
也可改用 `--file verification.txt` 核对单行校验码。两种模式互斥。
此示例的状态目录与工作目录必须分开。工作区内不能存放密钥、登录态或不可共享材料。
详见 [Worker 示例参数与安装](../packages/device-sdk/examples/README.md)。

### 在独立宿主中接入

服务端从根入口生成声明和候选投影，从 `/routing`、`/channel` 引入策略与渠道类型。
设备端从 `@openagentkit/device-sdk/worker` 导入 `createDeviceWorker`，显式注入受限的 `drivers`。
未注册驱动会在配对前失败。Worker 只报告本机已注册且获准的执行器，不会自动安装、登录或替换执行器。
执行器 ID 遵守 `^[a-z][a-z0-9_-]{0,63}$`，由宿主实现独立的登录和运行权限隔离。
默认只读。写入须配对允许、本轮获得批准、本机 `allowWrite` 复核通过。内置 Kit Server 按成员手动审批。
独立宿主可按[设备委派协议](protocol.md#独立宿主的设备委派)接入自动审批。工作区默认使用单独目录，明确授权家目录时须同时配置
`homeWorkspace`、`acceptTarget` 与驱动隔离，见[设备 SDK](../packages/device-sdk/README.md)。

### 独立进程嵌入调度

宿主可以在本机用 `openDeviceServer({ directory })` 打开独占队列，调用 `start(host, policy)` 绑定受信会话适配器。
将设备端的 POST 请求 `/api/kit/device-worker/<action>` 交给 `dispatchWorkerRequest(service, action, token, body, signal)`，
首次配对传空令牌，其他操作传 Bearer 对应的设备令牌。成功返回值包装在 `{ data }` 中，失败按 `DeviceError.code` 映射。
宿主负责证书、监听范围、请求大小和断线取消。跨机使用 HTTPS，明文只在回环地址开放。设备端接口不提供成员管理、
审批、邀请或应用调用。调度机自身也可以使用独立配对主动领单。退出时先关闭监听并等待请求结束，再调用 `close()`。

## 如何确定目标

- 默认使用本人配对设备的默认执行器。多台设备时首次派单须用 `deviceId` 指定一台。
  通过 `previousJobId` 续接时，Kit 要求原作业在同一会话已完成回填，并锁定原设备、项目和执行器。
- 受信宿主可在 `createApp(config, extensions, { deviceRouting })` 注入 `DeviceRoutingPolicy`，
  识别设备别名、点名或排除要求、专属触发词和续接冲突。策略只能在本轮已授权候选中选取目标。
  Kit 复核模型选择，禁止增加设备或写权限。首期没有跨设备全盘搜索。

## 断线、取消和回执

设备侧库 v3 可从 v1、v2 原位升级。恢复时需保留原 Kit 主库和设备侧库。发送前先持久化本轮允许的候选及提示摘要。
若 MA 已受理而本轮登记中断，Kit 只在成员、会话、唯一事件 ID 和正文摘要都匹配时恢复。不会重新选设备或重发。

发题期间撤权或超时后，队列仍原子登记已经受理的事件，同时关闭轮次。设备不能领取该轮。
默认恢复不会返回已取消的任务。受信工作台可显式传入 `includeClosed`，只用于核对原受理编号和关闭本地占位。
取消已生成的设备任务时，宿主用撤销前的摘要再次核对原用户事件和工具调用。已换轮时不得中断新会话。

解除配对前先停止 Worker，在持有设备实例锁的宿主内调用 `assertWorkerSettled(state)`。
有未结开工、待交结果或账本不可读时会抛错。保留配对目录，沿用原身份重启并核对，不删除账本。
明确拒绝开工且无待交结果时允许解除。

| 时机 | Kit 与设备的行为 |
| --- | --- |
| 设备离线 | 保留定向队列。45 秒无心跳视为离线，设备恢复后重新核对权限和 MA 原始调用 |
| 已领取或 ACK，尚未申请启动许可 | 默认租约 30 秒，超时后可在原设备重新领取，旧租约不能取得许可 |
| 已申请启动许可但响应未知，或开工后失联 | 不自动重跑。查本机执行记录，按原租约核对许可与结果 |
| 已提交结果，回执丢失 | Worker 保留本机结果，重交同一份。Kit 只核对原调用及内容摘要，不重复发送 MA 写请求 |
| 一笔结果长期未确认 | 常驻 Worker 单独限频对账，不阻塞其他作业的心跳和领取，执行器仍串行工作 |
| 撤权与结果提交并发 | 常驻 Worker 停止领单，对已落盘结果最多再核对一轮，总计不超过 10 秒。未确认的原文留在设备侧，外部主动停止可立即打断 |
| 撤销、取消、原待办已失效 | 阻止新开工。迟到的原结果仅留核对记录，已经发生的副作用无法撤销 |
| MA 已收到结果 | 作业 `delivered` 表示原调用的回填已经核实。还要检查结果状态、MA 最终答复与渠道送达 |

`KIT_DEVICE_JOB_TTL_MS` 默认 86400000。这个值只限定 Kit 等待时长。平台是否在长时间离线后保留原待办，
仍需重新读取原会话确认。已进入发送意图但无确切回执时保留待核对状态，不用新的调用替代。

## 渠道接入

Kit Server 提供[成员与会话核验接口](interfaces.md#设备宿主与策略)。接力宿主提供渠道连接函数、业务策略、
已登录的消息适配器和独立的送达账本。先在受信服务端完成成员和渠道身份映射，
不能从用户输入或模型参数推断 `owner` 和 `workspace`。以下为同进程组合片段。

```ts
import { createApp, createDeviceHost } from "@openagentpack/kit-server";

const app = await createApp(config, extensions, { deviceRouting });
const host = createDeviceHost(app, { owner: binding.owner, workspace: binding.workspace });
// connectDeviceChannel 由接力宿主提供，file 是接力侧的私有账本路径。
const channel = connectDeviceChannel(host, binding, adapter, policy, { file });
```

`binding` 固定租户、本人账号、百炼工作空间和 Kit 成员。适配器通过 `current`、`original`、`send`、`find`
读取渠道身份、原消息及发送回执。Kit 的 `host` 提供 `authorize`、`submit`、`recover`、`preview` 和 `cancel`。
回传由接力核验，不在 Kit 的设备队列中保存渠道凭据、原文或送达记录。

1. `receive(sessionId, {room, messageId})` 核对身份并去重。宿主的 `route` 策略判断联系人白名单、
   原生群提及、转发标记、入口前缀与执行器专属词。非本人请求必须由本人 `takeover(id)` 后才能提交。
2. `preview(id)` 从权威历史重建答复，核对设备回填、原轮和终态。宿主的 `review` 策略可将私密追问标为
   `private`，此时只能由本人核对，不能向原会话发送。
3. 本人明确批准当前预览后调用 `approve(id, digest)`。发送前写入意图。结果未知时用 `reconcile(id)`
   回查原会话的唯一引用回复，不能重发。`cancel(id)` 可取消待接手或已提交且尚未进入回传的任务。
   已提交的取消须等 Kit 确认才显示已取消。处于 `cancelling` 时使用 `reconcile(id)` 核对原轮。
   关闭宿主前调用 `close()`。

每轮只能有一个回复方。已由原生 IM 渠道自动发送的会话不能再由接力发送。百炼事件回调只唤醒已有轮次，
验签、持久化去重后再查 MA。托管 OAuth 和机器人渠道的真实权限、持续接收和人员映射需要另验。
本仓没有默认开启钉钉轮询，也不会把本机的 DWS 登录态传到云端。

相关说明见 [接口](interfaces.md#独立设备与任务)、[架构决策](adr/0040-device-worker.md)、
[实测记录](research/2026-12-26-device-worker-results.md)和[平台提案](research/2026-12-26-ma-platform-contract.md)。
