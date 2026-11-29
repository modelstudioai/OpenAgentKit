# OpenAgentKit 协同 SDK

Browser 和 Node.js 连接同一个[协同中心](../collaboration-center/README.md)。两个入口共享会话、配对和工具协议，可按设备组协作。工具端断开后，聊天端仍能在原 Session 继续对话。恢复连接并重新登记后，可以在原 Session 发起新的工具调用。

## 安装

```bash
npm install /path/to/openagentkit-collaboration-sdk-0.1.0.tgz
```

浏览器应用从 `@openagentkit/collaboration-sdk/browser` 导入，Node.js 24+ 从 `@openagentkit/collaboration-sdk/node` 导入。两个入口使用 ESM 并提供 TypeScript 声明。

## Browser SDK

设备组拥有者先通过[管理 API](../../docs/interfaces.md#协同中心独立接口)生成一次性配对码。下面的示例需要包含 `chat` 和 `tools` 两种权限的配对码。

```ts
import { createBrowserClient } from "@openagentkit/collaboration-sdk/browser";

const client = createBrowserClient({
  baseUrl: centerUrl,
  onConnectionState: (state) => renderConnection(state),
  onError: (error) => renderError(error.message),
});

const credentials = await client.pair(pairingCode, "财务工作台");
await client.connect(credentials);

const scope = new AbortController();
const tool = await client.registerTool({
  name: "read_page_filter",
  description: "读取当前对账期间",
  inputSchema: { type: "object", additionalProperties: false },
  annotations: { readOnlyHint: true },
  execute: () => ({ period: getSelectedPeriod() }),
}, { webMcp: true, signal: scope.signal });

const session = await client.createSession();
const unwatch = client.watchSession(session.id, renderSessionView);
const commandId = crypto.randomUUID();
await client.sendMessage(session.id, commandId, "帮我读取当前对账期间");
```

- `registerTool` 默认发布到协同中心且需要审批。设置 `webMcp: true` 时，同一定义也会尝试注册到 `document.modelContext`。返回的 `webMcp` 表示注册成功、API 不可用或此注册失败。中心工具在浏览器无原生支持时照常可用。
- 页面卸载组件时可以调用 `scope.abort()` 或 `await tool.dispose()`。两条注册路径都释放。结束页面客户端时调用 `unwatch()` 和 `client.disconnect()`。
- 会话订阅返回最新 Session、历史 `items` 和当前的 `liveEvents`。历史来自中心，中心将两种上游的文本增量投影为 `event_delta`。视图应作为快照渲染。重连自动订阅并补读，页面刷新后可重新打开保存的 Session ID。
- 生产环境的页面 HTTPS origin 需要加入 `COLLAB_ALLOWED_ORIGINS`，SDK 根据中心地址使用 WSS。业务应用可通过 `credentialStore` 保存并加载设备凭证。单份设备凭证对应一条有效连接，两个独立页面使用各自的配对凭证。
- `sendMessage` 的成功回执表示中心已受理。提交结果不明确时用 `getCommand(sessionId, commandId)` 查原命令。SDK 重连时只恢复订阅和工具登记。

原生注册接口见 [Chrome WebMCP Imperative API](https://developer.chrome.com/docs/ai/webmcp/imperative-api) 和 [WebMCP 草案](https://webmachinelearning.github.io/webmcp/)。

## Node.js SDK

```ts
import { createFileInvocationStore, createNodeClient } from "@openagentkit/collaboration-sdk/node";

const client = createNodeClient({
  baseUrl: centerUrl,
  invocationStore: createFileInvocationStore(invocationDirectory),
});

await client.registerTool({
  name: "read_local_reconciliation",
  description: "读取本机对账差异摘要",
  inputSchema: {
    type: "object",
    properties: { period: { type: "string" } },
    required: ["period"],
    additionalProperties: false,
  },
  execute: async ({ period }, { signal }) => readLocalSummary(period, signal),
});

await client.connect(await client.pair(pairingCode, "财务电脑"));
```

宿主决定本地工具的权限和工作区。调用记录以 `invocationId` 为键。`createFileInvocationStore` 适合按设备单独保存记录，另一进程可以恢复已保存的回执。运行实例默认使用内存记录。收到回放时只回填已记录结果，未明确完成的调用通过 `onError` 报告。文件记录包含工具结果，请用有权限隔离的目录，并由宿主管理保存期限。

## 启动独立 Demo

准备独立 PostgreSQL 测试库。从仓库根目录构建并启动。本地 Demo 使用模拟 Managed Agents，包含真实中心、审批 API、浏览器网页工具和 Node.js 本地工具。

```bash
pnpm --filter @openagentkit/collaboration-sdk... build
COLLAB_DEMO_DATABASE_URL='<测试库连接串>' pnpm --filter @openagentkit/collaboration-sdk demo
```

1. 打开终端列出的聊天页和网页工具页。分别输入对应的一次性配对码。
2. 从另一个终端用输出的地址和配对码启动本机工具。设置独立的 `COLLAB_DEVICE_DIR` 后，重启可复用写入该目录的有效设备凭证。

   ```bash
   COLLAB_CENTER_URL='http://127.0.0.1:8793' COLLAB_PAIR_CODE='<Node.js 配对码>' \
     COLLAB_DEVICE_DIR='/tmp/collaboration-demo-device' pnpm --filter @openagentkit/collaboration-sdk demo:node
   ```

3. 在聊天页新建会话，发送「执行对账」。分别批准读取网页筛选条件和读取本地对账摘要。可在另一个已配对聊天页打开同一个 Session ID 查看同步。
4. 断开网页工具，并停止 Node.js 工具。继续发送「帮我列出跟进待办」可用已有结果继续对话。网页工具恢复连接后，重启 Node.js 工具，在同一个 Session 再发「执行对账」。

Android 宿主可用终端输出的独立配对码接入同一设备组。电脑审批、锁屏文件操作及移动端续聊见 [Android 文件 Demo](../collaboration-sdk-android/README.md#电脑读写-android-文件-demo)。

### PC Chat UI 与手机

使用同一条启动命令。通过进程环境提供 `COLLAB_AGENTS_BASE_URL`（以 `/compatible-mode/v1` 结尾）和 `COLLAB_AGENTS_API_KEY`，即可连接真实百炼 Agents API。可以用 `COLLAB_AGENTS_MODEL` 指定模型。省略上游配置时使用模拟 Managed Agents。

打开终端列出的 PC 聊天页（默认 `http://127.0.0.1:8792/pc/`），使用浏览器配对码。该页复用 OpenAgentKit 的 `Chat` 组件。先让 Android 或 iOS 注册文件工具，然后新建会话，发出首条消息并在 Chat UI 查看写入审批。Demo 的管理端点只在本机回环地址监听。

iOS 演示打开 `/pc/?device=ios`，手机端填终端输出的 iOS 中心地址并用独立配对码。见 [iOS 文件 Demo](../collaboration-sdk-ios/README.md#pc-读写-ios-文件-demo)。

联调脚本也可以给 `startDemo` 传入 `agents` 适配器。两个上游的端侧工具接入见 [协同中心](../collaboration-center/README.md#给-agents-api-会话接端侧工具)。

## 打包与验证

```bash
pnpm --filter @openagentkit/collaboration-sdk... build
pnpm --dir packages/collaboration-sdk pack --pack-destination /tmp
pnpm --filter @openagentkit/collaboration-sdk typecheck
pnpm --filter @openagentkit/collaboration-sdk test
```

为浏览器 E2E 配置 `COLLAB_TEST_DATABASE_URL` 及 `COLLAB_TEST_CHROME`（Chrome 可执行文件路径）。设置 `COLLAB_TEST_WEBMCP=1` 可在具备原生 API 的 Chrome 验证双注册。首次运行测试前构建协同中心及其依赖。E2E 使用模拟数据，覆盖配对隔离、多端同步、工具审批、离线续聊与重连。
