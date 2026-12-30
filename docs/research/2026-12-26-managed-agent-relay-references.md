# 远程 Agent 如何调用自有设备上的能力

2026-12-26 · 公开源码核对 · [MA 接力实验方案](./2026-12-25-device-routing.md)

**最接近接力的是应用接收一次工具调用，把整项任务交给已授权设备，再把结果交回原会话。**
自托管沙箱解决命令和文件操作在哪里运行。用户有多台设备时，选择哪台设备、由哪个本地 Agent 接单，仍需单独验证。

下文核对了公开代码和接口文档，未部署或运行这些项目。链接指向上游主分支，行号可能随版本变化。

## Claude Managed Agents

| 公开实现 | 源码可确认的行为 | 对接力的启发 |
| --- | --- | --- |
| Anthropic [自托管沙箱](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes) | [主机领单脚本](https://github.com/anthropics/claude-quickstarts/blob/main/managed-agents/self-hosted-sandboxes/docker-memory/on-work.sh#L20-L54)按会话启动容器，跳过已运行的同名容器。[Python Worker](https://github.com/anthropics/claude-quickstarts/blob/main/managed-agents/self-hosted-sandboxes/docker-memory/worker.py#L32-L64)用单会话凭据处理工作项。 | 主机持有环境凭据，执行端只拿本次任务所需权限。同一队列上的 Worker 抢单不能证明 MA 选对了设备。 |
| Cloudflare 自定义工具 | [IsolateRunner](https://github.com/cloudflare/claude-managed-agents/blob/main/src/isolate/runner.ts#L192-L224)按会话核对工具名集合与访问策略。[toolRunner](https://github.com/cloudflare/claude-managed-agents/blob/main/src/isolate/runner.ts#L638-L657)处理 `agent.custom_tool_use` 并回填 `user.custom_tool_result`。 | 换目录、撤权或工具变化后复查绑定。这里的执行端是 Cloudflare 工作区。 |
| Anthropic Slack 接入 | [建会话](https://github.com/anthropics/claude-quickstarts/blob/main/managed-agents/slack/src/agent.ts#L21-L49)时记录并签名频道、线程与会话的映射。[Webhook](https://github.com/anthropics/claude-quickstarts/blob/main/managed-agents/slack/src/managed-agents-webhook.ts#L79-L183)核验映射后将结果发回原线程。 | 回复目标由中继核验。设备执行、MA 收到结果和消息送达应分别记账。 |

Slack 接入与自托管 Docker Worker 是两个独立示例。前者证明如何关联消息，后者展示如何在自有环境执行。

## OpenAI Agents API

| 公开实现 | 源码可确认的行为 | 对接力的启发 |
| --- | --- | --- |
| OpenAI 官方 Slack Bot | [会话与执行器](https://github.com/openai/openai-cookbook/blob/main/examples/agents_api/apps/slack_bot/agent.py#L29-L132)通过 `client.beta.agents.sessions.create` 建立 `self_hosted` 会话，每个 Slack 线程复用自己的会话和 Docker 容器。容器运行 `codex exec-server`。 | 会话绑定与执行环境生命周期由接入方维护，续聊先确认原绑定仍然有效。 |
| 同一 Slack Bot 的业务工具 | [工具定义](https://github.com/openai/openai-cookbook/blob/main/examples/agents_api/apps/slack_bot/tools.py#L13-L95)和[组装声明](https://github.com/openai/openai-cookbook/blob/main/examples/agents_api/apps/slack_bot/connections.py#L53-L65)定义可调用范围，[会话流](https://github.com/openai/openai-cookbook/blob/main/examples/agents_api/apps/slack_bot/agent.py#L129-L135)通过 `tool_handlers` 绑定当前频道的处理函数。 | 云端能看到函数合同，实际调用依赖应用侧上下文。可用同样的边界承接 `run_local_agent`。 |
| OpenClaw | [注册 Agents API 运行时](https://github.com/openclaw/openclaw/blob/main/extensions/agentsapi/index.ts#L1-L21)，[配置](https://github.com/openclaw/openclaw/blob/main/extensions/agentsapi/config.ts#L78-L94)可选 `self_hosted`。[部署说明](https://github.com/openclaw/openclaw/blob/main/extensions/agentsapi/README.md#L233-L246)要求外部管理执行器的启动、重连和清理。 | 同一会话明确一个执行器管理方，避免多个入口重复启动。 |
| Apple Sandbox | [Mac 上的 Go CLI](https://github.com/sugarforever/apple-sandbox/blob/main/cmd/apple-sandbox/main.go#L148-L179)为会话启动 Apple 容器虚拟机，[入口脚本](https://github.com/sugarforever/apple-sandbox/blob/main/image/executor/entrypoint.sh#L25-L28)用环境 ID 和连接地址启动执行器。 | 证明有 Mac 宿主适配代码。命令运行在虚拟机内，不能据此推断能控制 Mac 上已有的桌面 Agent。 |

按 [OpenAI 自托管沙箱协议](https://developers.openai.com/api/docs/guides/agents-api/environments/self-hosted)，
云端控制执行循环，`codex exec-server` 提供命令、文件和本地 MCP 能力。
另一个常见的 [OpenAI Agents SDK 示例](https://github.com/openai/openai-agents-python/blob/main/examples/basic/hello_world.py#L3-L13)
在应用里调用 `Runner.run`。只看到 SDK、MCP 或本机 CLI 运行记录，无法证明项目使用了 Agents API 托管会话。

## Kit 需要自行验证的部分

1. **谁选设备。** 记录 MA 实际可见的授权候选与首个目标。中继已筛成单机的题单列。默认执行器、专属触发词和续聊绑定沿用接力规则。
2. **谁执行。** 用目标设备的启动许可、本地 Agent 的执行回执和合成文件标记核对结果。普通文件工具直接完成的任务单列。
3. **谁回传。** 原生 Function 按原调用核验唯一回填，再核对原会话的实际送达。结果不明时回查原记录，不能重派已执行任务。

上述项目未提供可直接采信的“MA 从多台物理设备中选择一台，派给指定本机 Agent，再回到原钉钉会话”的准确率。
百炼能力以 [Kit 的本机调用协议](../protocol.md#本机-function-调用)及独立实测为准。

## 对可选调度包和原生续接的取舍

| 可核实的公开做法 | Kit 与接力的选择 |
| --- | --- |
| Claude 的[环境工作队列](https://platform.claude.com/docs/en/managed-agents/self-hosted-sandboxes)与[条件续租](https://platform.claude.com/docs/en/api/beta/environments/work/heartbeat) | 设备出站，配对和租约共同决定可执行范围。明确指定设备离线时保留目标 |
| OpenAI 的[环境连接生命周期](https://developers.openai.com/api/docs/guides/agents-api/environments/lifecycle)与[待办函数交付](https://developers.openai.com/api/docs/guides/agents-api/tools/functions) | 设备联网、MA 仍持有原待办和结果已被接收分别核实。其输入等待上限只适用于该接口 |
| [GitHub Actions Runner](https://github.com/actions/runner/blob/main/src/Runner.Listener/JobDispatcher.cs#L350-L375) 在工作启动前等待首次续租 | 未获明确许可不能执行。许可响应丢失时保留未知结果，禁止重跑 |
| OpenClaw 的[节点会话托管](https://docs.openclaw.ai/nodes/session-hosting)和[待办与授权](https://docs.openclaw.ai/gateway/protocol/rpc-devices-nodes-and-approvals) | 保留设备、工作目录和原生线程的绑定。显式请求空闲设备时参考忙闲。名称相同的新配对不得继承旧任务 |
| [n8n Task Runners](https://docs.n8n.io/hosting/configuration/task-runners/) 与 [Nest 模块装配限制](https://github.com/nestjs/docs.nestjs.com/blob/master/content/fundamentals/lazy-loading-modules.md) | 同一 Server 启动前按配置加载控制器，独立的 Worker 主动连接 |
| [百炼 MA 快速开始](https://help.aliyun.com/zh/model-studio/managed-agents-quick-start) | 对账须核对历史中的原始调用和输出、主线程、最终回复与停止原因。单次 idle 不能证明交付 |

侧对话使用的 OpenClaw 源码基准为 [393d54e 的续接实现](https://github.com/openclaw/openclaw/blob/393d54ee3bc9c8aede456b9dad7ee30475c24fce/extensions/codex/src/session-catalog-node-continue.ts#L167-L197)。
本轮主对话可读公开文档，未独立取回该固定版本源码。实机效果仅按[两仓试验](2026-12-26-device-worker-results.md)计。

### 重试和容量

- 仅确认尚未启动的旧租约到期后可重领。跨进程等待保留定时补查，不因重连自动重放动作。
- 已配对设备按单执行槽处理。长轮询优先用入队、批准、能力恢复和状态变化唤醒。
- 仍采用单目录侧库。不能据本次双机实验推导容量上限。规模化前需测积压、恢复时间和磁盘用量。
  终态摘要、已消费引用和幂等键的保留期限须与上游重放窗口一并制定。本轮不自动删除未决回执或活动账本。
