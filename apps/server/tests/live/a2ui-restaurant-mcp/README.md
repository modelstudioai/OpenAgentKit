# A2UI 找餐厅

A2UI Restaurant Finder 演示，支持 OpenAgentKit 的 MCP Apps 聊天面板，也可在 Codex 桌面端通过 stdio 注册。餐厅、预订和确认编号由演示服务内置的 Mock 返回。餐厅图片随 HTML 一起打包。

会话链路、A2UI 消息、沙箱和实际验收见 [OpenAgentKit A2UI 找餐厅方案与实现](../../../../../docs/research/a2ui-restaurant-mcp-app.md)。

## 接入 OpenAgentKit

从仓库根目录构建远程服务包。

```bash
npm --prefix apps/server/tests/live/a2ui-restaurant-mcp ci
node apps/server/tests/live/a2ui-restaurant-mcp/build.mjs .scratch/a2ui-restaurant-mcp/fc
```

将生成的 `restaurant-mcp.mjs` 和 `panel.html` 部署到同一目录，用 Node.js 22 或更新版本运行 `restaurant-mcp.mjs`。HTTP 服务默认监听 9000 端口的 `/mcp`。在部署环境分别设置 `MCP_DEMO_AGENT_TOKEN` 和 `MCP_DEMO_HOST_TOKEN`。

1. 在 MA 中注册该 HTTPS MCP 地址，使用 Agent 令牌，只启用入口工具 `find_restaurants`。
2. 在 Kit Server 的 `KIT_MCP_APP_BINDINGS` 中追加一项。填入 MA 的 `agentId`、注册后的 MCP `serverId`、相同 HTTPS `url` 和宿主 `token`，设置 `launchTool: "find_restaurants"` 与 `tools: ["restaurant_ui_action"]`。
3. 在 Kit 中创建绑定该 MA 和固定版本的模版，完成上架确认后从员工端对话发送「找几家上海餐厅」。

在聊天面板点「仅看川菜」并选一家餐厅，填写人数和日期时间，确认页显示相同信息和模拟编号。验收应观察 Kit 的面板资源请求和后续工具回调。构建会校验单个 HTML 资源符合 Kit 的 1 MiB 上限。

## Codex 桌面端

在 OpenAgentKit 根目录执行。

```bash
demo_dir="$PWD/apps/server/tests/live/a2ui-restaurant-mcp"
trace_dir="$PWD/.scratch/a2ui-restaurant-mcp"
mkdir -p "$trace_dir"
npm --prefix "$demo_dir" ci
npm --prefix "$demo_dir" run build
node_bin=$(node -p 'require("node:fs").realpathSync(process.execPath)')
codex mcp add a2ui_restaurant_finder \
  --env "A2UI_RESTAURANT_TRACE=$trace_dir/desktop.ndjson" \
  -- "$node_bin" "$demo_dir/server.mjs"
```

在 Codex 桌面端让 `a2ui_restaurant_finder` 的 `find_restaurants` 打开上海餐厅列表。点「仅看川菜」，选择「灶边小馆」，填写日期、时间、人数和饮食备注，再点「确认模拟预订」。确认页应显示同一家餐厅、提交的订位信息和 `DEMO-` 编号。如果客户端在消息内显示面板，可以点展开后继续。

使用 `desktop.ndjson` 核对 `resources/read`、筛选、选择餐厅和模拟确认的 MCP 回调。日志记录阶段和模拟预订摘要，饮食备注只用于生成当前确认页。

## 上游来源

页面沿用 A2UI v0.9 的 [Restaurant Finder 列表、订位表单与确认页](https://github.com/a2ui-project/a2ui/tree/a0281b025dc816c2c5f03f4122be1a4a64063381/samples/agent/adk/restaurant_finder/examples/0.9)，`fixtures/` 保留上游 JSON。照片来自同一版本的 [Restaurant Finder 图片目录](https://github.com/a2ui-project/a2ui/tree/a0281b025dc816c2c5f03f4122be1a4a64063381/samples/agent/adk/restaurant_finder/images)，随 Demo 缩小后使用。上游素材按 [Apache 2.0](fixtures/LICENSE) 许可使用。面板使用官方 Lit 渲染器，通过 MCP Apps 桥接接收 A2UI 消息并调用服务端工具。
