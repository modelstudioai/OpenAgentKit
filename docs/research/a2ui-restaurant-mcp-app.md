# OpenAgentKit A2UI 找餐厅方案与实现

在 OpenAgentKit 员工端输入「找几家上海餐厅」，Managed Agent（MA）会打开一张可操作的餐厅面板。用户可在同一条对话消息里的面板中筛选菜系、选择餐厅、填写订位信息并确认。MA 与 OpenAgentKit 的接入链路实际运行，餐厅查询和预订使用演示服务内的 Mock 数据。

面板由 **MCP Apps** 交付，界面内容由 **A2UI v0.9** 描述。MCP Apps 负责找到 HTML、挂载沙箱和转发工具调用。HTML 自带 A2UI Lit 渲染器，用来把服务端返回的组件、数据绑定和动作变成用户可以操作的界面。找餐厅逻辑留在独立的演示服务里，Kit 继续使用已有的通用宿主和会话接口。 [MCP Apps 接入 A2UI 的官方示例](https://a2ui.org/guides/a2ui-in-mcp-apps/) · [Kit MCP Apps 协议](../protocol.md#mcp-apps)

## 从对话打开面板

```mermaid
sequenceDiagram
    actor User as 员工端用户
    participant MA as Managed Agent
    participant MCP as 找餐厅 MCP 服务
    participant Kit as Kit Server
    participant Web as Kit Web 聊天页
    participant App as 沙箱内的 A2UI 面板

    User->>Web: 发送「找几家上海餐厅」
    Web->>Kit: 发送会话消息
    Kit->>MA: 转发会话消息
    MA->>MCP: tools/call find_restaurants
    MCP-->>MA: 餐厅数据与首屏 A2UI 消息
    MA-->>Kit: 会话工具调用和结果事件
    Kit-->>Web: 成功完成的 MCP 工具调用
    Web->>Kit: 按 sessionId / callId 请求面板资源
    Kit->>MA: 从会话历史核对调用来源和结果
    Kit->>MCP: tools/list + resources/read
    MCP-->>Kit: ui:// HTML 面板
    Kit-->>Web: HTML、原调用输入和结果
    Web->>App: 挂载沙箱并交付初始工具结果
    User->>App: 筛选、选餐厅、确认模拟订位
    App->>Web: tools/call restaurant_ui_action
    Web->>Kit: 转发当前面板的操作
    Kit->>MCP: 校验会话和工具白名单后调用
    MCP-->>App: 经 Kit 和 Web 返回下一组 A2UI 消息
```

`find_restaurants` 由 MA 调用，接受 `city`、`cuisine` 两个可选参数。工具声明的 `_meta.ui.resourceUri` 指向 `ui://a2ui-restaurant-finder/panel.html`。工具结果包含给 MA 使用的简短摘要、`application/a2ui+json` 资源，以及 `structuredContent.a2ui` 中的同一组消息。首屏布局和结果数据随工具结果进入会话，渲染器本身在后续读取的 HTML 中。 [工具注册与结果结构](../../apps/server/tests/live/a2ui-restaurant-mcp/register.mjs)

Kit Web 在已完成的 MCP 工具消息下请求面板。Kit Server 用会话归属和 `use` 权限检查请求，从 Provider 历史按 `call_id` 匹配 `mcp_call` 与成功的 `mcp_call_output`，再核对 Agent、MCP 服务及启动工具的绑定。匹配成功后，服务端向配置好的 MCP 查询工具声明、读取 `ui://` 资源，并把 HTML、原始输入与工具结果返回给 Web。打开面板读取的是已有工具结果。 [Kit 会话权限与工具绑定](../../apps/server/src/service/staff/mcp-apps.ts) · [面板 HTTP 接口](../interfaces.md)

## A2UI 如何渲染和处理点击

演示保留官方 Restaurant Finder 的单列列表、双列列表、订位表单和确认页样例。服务端根据阶段复制对应样例，再填入中文文案、筛选控件与本次数据。每次返回 `createSurface`、`updateComponents`、`updateDataModel` 三条 A2UI 消息，分别声明界面、组件树和数据。面板收到消息后，由 `MessageProcessor` 交给 Lit 基础组件目录渲染 `a2ui-surface`。 [固定版本的官方样例](https://github.com/a2ui-project/a2ui/tree/a0281b025dc816c2c5f03f4122be1a4a64063381/samples/agent/adk/restaurant_finder/examples/0.9) · [Mock 数据与模板适配](../../apps/server/tests/live/a2ui-restaurant-mcp/model.mjs)

| 用户操作 | A2UI 动作 | 服务返回的界面 |
| --- | --- | --- |
| 搜索或点「仅看川菜」 | `search_restaurants` | 按城市和菜系过滤后的餐厅列表或空结果 |
| 点「选择餐厅」 | `book_restaurant` | 已绑定餐厅名称、图片与地址的订位表单 |
| 点「确认模拟预订」 | `submit_booking` | 校验通过后显示订位摘要和 `DEMO-` 编号，校验失败时在当前表单提示 |

以订位为例，A2UI 动作上下文从表单的数据模型取出餐厅、人数和日期时间等值。面板将其封装成 `restaurant_ui_action` 的参数，由 MCP Apps 桥接交给 Web 宿主。Web 通过 Kit 的 `POST /api/kit/sessions/:sessionId/mcp-apps/:callId/tools` 转发。服务端重新校验会话权限和工具白名单，MCP 演示服务校验餐厅及订位输入并返回确认界面。面板处理新消息后替换当前界面。 [面板动作和界面更新](../../apps/server/tests/live/a2ui-restaurant-mcp/panel.mjs) · [Web 宿主转发](../../apps/web/src/features/chat/mcp-app-panel.tsx)

下面是提交操作的主要字段。

```json
{
  "name": "restaurant_ui_action",
  "arguments": {
    "action": "submit_booking",
    "input": {
      "restaurantName": "灶边小馆",
      "partySize": "3",
      "reservationTime": "2026-12-18T18:30",
      "dietary": "少辣"
    }
  }
}
```

面板在请求期间暂时禁用当前控件，结束后恢复。Mock 预订根据餐厅、人数和日期时间生成可重复的演示编号，确认页由当前响应生成。重新打开或刷新会话时，Kit 会用原始的 `find_restaurants` 结果重建首屏，模拟确认状态随当前面板运行。 [面板请求状态](../../apps/server/tests/live/a2ui-restaurant-mcp/panel.mjs) · [模拟确认逻辑](../../apps/server/tests/live/a2ui-restaurant-mcp/model.mjs)

## 打包、部署与访问边界

1. **构建自包含面板。** `build.mjs` 用 esbuild 把 Lit 渲染器、MCP Apps 桥接和本地照片打包进一个 HTML。JavaScript 经 gzip 压缩并编码后内嵌，由浏览器的 `DecompressionStream` 解压执行。实测产物从 1,484,165 字节降到 726,156 字节，符合 Kit 的 1 MiB 面板资源上限。构建脚本和 Kit 的资源读取都会校验大小。 [构建脚本](../../apps/server/tests/live/a2ui-restaurant-mcp/build.mjs) · [资源读取边界](../../apps/server/src/gateway/shared/mcp-app-client.ts)
2. **配置独立的访问角色。** 演示使用函数计算 HTTPS `/mcp` 端点。MA 和 Kit Server 使用不同的 Bearer 令牌。MA 只发现 `find_restaurants`，Kit 服务端使用宿主令牌读取面板和调用工具。`KIT_MCP_APP_BINDINGS` 用 `agentId`、`serverId`、`launchTool` 绑定来源，并把 `tools` 白名单限制为 `restaurant_ui_action`。URL 和令牌保存在服务端配置中。 [HTTP 入口与令牌隔离](../../apps/server/tests/live/a2ui-restaurant-mcp/http.mjs) · [部署与绑定步骤](../../apps/server/tests/live/a2ui-restaurant-mcp/README.md)
3. **在 Kit 沙箱中展示。** Web 宿主通过外层代理 iframe 把 HTML 交给内层沙箱，双方用 `postMessage` 走 MCP Apps 桥接。照片在构建时内嵌，面板把 `mock-photo:` 引用解析成打包好的 `data:` 图片。内外两层 CSP 都允许 `img-src data:`，因此食物照片可在沙箱中显示。远程 MCP 请求仍由 Kit Server 发出。 [沙箱及 CSP](../../apps/web/src/features/chat/mcp-app-sandbox.html)
4. **把入口交给员工端。** Kit 模版绑定固定版本的 MA 和运行环境。执行上架计划并显式确认后，获得 `use` 权限的演示成员可以在员工端打开对话。 [模版上架接口](../interfaces.md) · [验收方法](../validation.md)

## 实际验证

从已上架的 OpenAgentKit 员工端发起「找几家上海餐厅」，MA 返回 4 家，点击「仅看川菜」后列表更新为 2 家。选择灶边小馆，填写 2026 年 12 月 18 日 18:30、3 位、少辣，确认页回显了相同信息并生成 `DEMO-75748E`。面板资源请求和筛选、选择餐厅、提交确认三次回调均返回 HTTP 200，餐厅列表和确认页的内嵌照片也实际显示。

同一套工具与面板还保留了本地 stdio 入口。此前已通过 Codex 内置浏览器的验证宿主走通流程，Codex 原生 MCP App 面板的端到端交互仍待验证。 [Codex 本地注册方式](../../apps/server/tests/live/a2ui-restaurant-mcp/README.md#codex-桌面端)
