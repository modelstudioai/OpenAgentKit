# 端云协同中心

OpenAgentKit 的独立 Node.js 服务。设备 SDK 通过 HTTPS/WSS 接入，中心可连接百炼 Agents API 或 Managed Agents API。管理端通过公开 API 完成设备分组、配对、解绑及审批，可以自行实现界面。

## 部署

接入应用可使用 [Browser 与 Node.js SDK](../collaboration-sdk/README.md)，独立 Demo 可验证配对、会话同步和两端工具。

需要 Node.js 24+、PostgreSQL、OIDC 服务和支持所选上游的百炼工作空间。从仓库根目录安装依赖并构建：

```bash
pnpm install
pnpm --filter @openagentkit/sdk build
pnpm --filter @openagentkit/collaboration-center build
```

在环境或受控进程配置中提供：

| 变量 | 用途 |
| --- | --- |
| `COLLAB_DATABASE_URL` | PostgreSQL 连接地址。服务启动时初始化 `collaboration_*` 表 |
| `COLLAB_UPSTREAM` | 选择 `agents-api` 或 `managed-agents`。省略时按上游 URL 路径识别 |
| `COLLAB_AGENTS_BASE_URL` | Agents API 使用 `https://{workspace_id}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，Managed Agents 使用 `https://{workspace_id}.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio` |
| `COLLAB_AGENTS_MODEL` | Agents API 使用的模型，默认 `qwen3.8-max` |
| `COLLAB_AGENTS_API_KEY` | 服务端百炼凭证 |
| `COLLAB_AGENTS_AGENT_ID` | 已有的 Managed Agent ID，模型沿用该 Agent 的配置 |
| `COLLAB_AGENTS_ENVIRONMENT_ID` | 已就绪的 Managed Agent Environment ID |
| `COLLAB_AGENTS_MCP_SERVER_NAME` | 启用端侧工具时，已绑定到该 Agent 的 MCP 服务标识 |
| `COLLAB_MCP_SESSION_SECRET` | 启用端侧工具时，至少 32 字节的随机密钥，多实例使用同一值 |
| `COLLAB_AGENTS_INSTRUCTIONS` | 可选的系统提示词。Managed Agents 省略时继承 Agent |
| `COLLAB_OIDC_ISSUER` | 用户 access token 签发者 |
| `COLLAB_OIDC_AUDIENCE` | 用户 access token 的 API audience |
| `COLLAB_OIDC_JWKS_URL` | OIDC JWKS 地址 |
| `COLLAB_ALLOWED_ORIGINS` | 浏览器管理页与 SDK 页的受信任 origin，逗号分隔 |
| `COLLAB_HOST` / `COLLAB_PORT` | 监听地址，默认 `127.0.0.1:8790` |

`/api/v1/agentstudio` 是百炼 Managed Agents API 的固定上游路径前缀。设备和管理端使用协同中心自己的 `/v1/*` 路由。

**单实例**运行一次启动命令。也可以让 PostgreSQL 和中心位于同一台机器。无需负载均衡。

```bash
pnpm --filter @openagentkit/collaboration-center start
```

**多实例**使用相同的 PostgreSQL、OIDC 和上游配置，分别监听不同端口或容器。在负载均衡配置 HTTPS、WebSocket Upgrade、`/healthz` 和 `/readyz` 探针。替换或滚动停止实例前，客户端应具备重连逻辑。服务支持 PostgreSQL 持久化协调和 `LISTEN/NOTIFY`，两种部署都只依赖 PostgreSQL。为每个部署环境使用独立数据库，配置 PostgreSQL 的备份、连接超时和网络 ACL。

已有业务登录态可通过包的 `createCollaborationCenter({ databaseUrl, agents, authenticateUser, origins })` 注入身份验证。解析后的用户主体须稳定并区分签发方。

## 给 Agents API 会话接端侧工具

中心在首条消息发出时创建 `environment.type=none` 的远端 Session，把同组在线设备的工具作为内联 `function` 注册，最多 32 个。会话沿用创建时的工具清单。新增工具或变更工具定义后，开启新会话即可使用新清单。

百炼返回 `required_actions` 后，中心匹配组内目标设备并验证参数。需要审批的工具先进入审批队列。设备通过现有 WSS 执行，中心用原 `turn_id` 和 `call_id` 提交 `agent.session.input.tool_result`。中心对百炼发起出站 HTTPS，部署本地 Demo 也可完成这个往返。已登记设备离线时可以继续纯聊，设备按原定义重连后可重新调用工具。

[百炼 Agents API 概览](https://docs.bailian.console.aliyun.com/zh/model-studio/openai-compatible-agents-api-overview) · [创建会话](https://docs.bailian.console.aliyun.com/zh/model-studio/openai-compatible-agents-api-session-create) · [提交事件](https://docs.bailian.console.aliyun.com/en/model-studio/openai-compatible-agents-api-event-post)

## 给 Managed Agent 接端侧工具

1. 将协同中心的 `/v1/mcp` 通过 HTTPS 提供给百炼可访问的网络。
2. 在百炼工作空间登记一个 `streamableHttp` 自定义 MCP，URL 指向该端点。将请求头 `X-Collab-Session` 配置为占位符 `${X-Collab-Session}`。
3. 把该 MCP 服务挂到 `COLLAB_AGENTS_AGENT_ID` 指定的 Agent，启用 `list_device_tools` 和 `invoke_device_tool`。把该 MCP 服务标识填入 `COLLAB_AGENTS_MCP_SERVER_NAME`，配置共享的 `COLLAB_MCP_SESSION_SECRET`。中心创建会话时按 Session 设置 `mcp_configs`。
4. 反向代理的工具调用响应超时应覆盖 120 秒，客户端和百炼 MCP 层的超时也会影响可等待的时间。审批和设备调用状态可从中心管理 API 读取。

未配置这两个 MCP 环境变量时，中心可以处理会话、消息和同步。两个工具的 schema 可以用于 MCP 登记检查。实际查询设备和调用工具需要由中心向该会话签发的请求头。

切换上游时可复用设备组和配对记录。其他上游创建的会话保留原 ID，访问时返回 `legacy_session`。在当前上游创建新会话后可继续使用。

[Managed Agents API 概览](https://docs.bailian.console.aliyun.com/zh/model-studio/managed-agents-api-overview) · [百炼自定义 MCP 与会话级请求头](https://docs.bailian.console.aliyun.com/zh/model-studio/managed-agents-custom-mcp-skills)

## 接入

1. 用户通过管理 API 创建设备组，给各设备生成一次性配对码，按用途选择 `chat` 或 `tools`。
2. 设备调用 `POST /v1/pair`，保存自己的 Bearer 凭证。以该凭证连接 `/v1/runtime`，按需注册工具或订阅 Session。
3. 聊天设备通过 HTTP 创建草稿、提交消息和读历史。Agents API 的首条消息随 Session 创建请求一并提交。Managed Agents 先创建远端 Session，再订阅实时流并提交消息。后续各端复用同一个本地 Session ID。
4. 被选中的工具设备执行回调并提交结果。管理端审批默认打开，工具端只收到已授权的调用。

[HTTP 接口与管理入口](../../docs/interfaces.md#协同中心独立接口) · [WS 帧与断线恢复](../../docs/protocol.md#协同中心运行时协议)

## 验收

使用临时 PostgreSQL 数据库配置 `COLLAB_TEST_DATABASE_URL`，然后运行：

```bash
pnpm --filter @openagentkit/collaboration-center typecheck
pnpm --filter @openagentkit/collaboration-center test
```

测试覆盖 Agents API 首条消息、工具结果回填和 SSE 格式，以及 Managed Agents 的跨节点工具审批、设备撤销和节点退出后的原 Session 续聊。生产接入还需要用目标百炼工作空间联调，并按部署规模配置入口限流、监控和容量。当前包交付服务与协议，官方 UI 和各端 SDK 由独立客户端交付。

Android Kotlin 设备使用同一套配对、会话及工具协议。文件新建时可注册连接绑定工具。见 [Android SDK 与文件 Demo](../collaboration-sdk-android/README.md)。
