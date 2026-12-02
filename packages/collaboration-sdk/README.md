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

宿主决定本地工具的权限和工作区。调用记录以 `invocationId` 为键。`createFileInvocationStore` 适合按设备单独保存记录，另一进程可以恢复已保存的回执。运行实例默认使用内存记录。收到回放时，同一宿主进程中仍在执行的调用会等待原结果，已完成的调用直接回填回执。若只剩持久化的开始记录，SDK 通过 `onError` 报告结果未知。文件记录包含工具结果，请用有权限隔离的目录，并由宿主管理保存期限。

Node 宿主也可以从 `@openagentkit/collaboration-sdk/node` 导入 `createLocalFileTools`，直接执行本机工具。调用方提供目录授权及 Bash 审批回调。[Node 工具参数和返回值](docs/node-tools.md)

## 给一个会话授权本机目录

先由拥有 `chat` 权限的客户端创建会话草稿，将 `session.id` 交给已配对到同组、拥有 `tools` 权限的工具端。等工具端登记成功后再发送首条消息，Agents API 会在创建远端会话时收到可用工具。Managed Agents 可通过中心的 MCP 查询当前会话的工具。

| 工具 | 用途 | Browser | Node.js |
| --- | --- | --- | --- |
| `local_read` | 按行分页读取 UTF-8 文件，返回全文版本 | 默认登记 | 默认登记 |
| `local_glob` | 按通配符查找文件路径，支持分页 | 默认登记 | 默认登记 |
| `local_grep` | 搜索文件内容，返回匹配行及搜索遗漏 | 默认登记 | 默认登记 |
| `local_write` | 新建或覆盖文本文件，覆盖时校验版本 | 读写授权 | 配置 `writableRoots` |
| `local_edit` | 核对版本后，替换唯一匹配的原文 | 读写授权 | 配置 `writableRoots` |
| `local_bash` | 执行命令，启动、列出、查看日志或停止后台任务 | — | `bash: true` 且 macOS 支持工作区隔离 |

Browser 的读写授权要求 `access: "readwrite"`、已获授权的读写句柄和 Web Locks。

浏览器页面自行提供目录选择器和权限提示，SDK 只接收已经授权的句柄。以下代码放在页面按钮的点击处理函数中。

```ts
const directoryHandle = await window.showDirectoryPicker({ mode: "readwrite" });
const registration = await browserClient.registerLocalTools({
  sessionId: session.id,
  directoryHandle,
  access: "readwrite",
});
```

Node.js 工具端可将可写目录限制为工作区下指定的子目录。`bash: true` 单独授权 Shell 在整个所选工作区运行。两端都可用 `registration.names` 查看实际工具名。

```ts
const registration = await nodeClient.registerLocalTools({
  sessionId: session.id,
  root: projectPath,
  writableRoots: [projectPath],
  bash: true,
});
```

- 写文件、编辑文件、执行命令、后台启动和停止任务都在聊天页逐次确认。卡片显示目标设备和工作区，执行或停止 Bash 时还显示命令和起始目录。用户批准一次，中心据此派发，Node 核验这次调用并执行。查看任务列表或日志可直接执行。
- 每次登记只授权一台设备上的一个会话。更换目录时重新调用 `registerLocalTools`，撤权时调用 `await registration.dispose()`。两者都会使旧批准失效并清理该授权的后台任务。Node 工具端保持运行时，关闭聊天页或网络短暂中断后，项目仍可访问。显式 `disconnect()` 会使已发起但尚未完成的本机工具登记失效。宿主可以等待它清理全部任务，任何一项清理失败时 Promise 会在其余清理完成后拒绝。
- 浏览器刷新后由用户重新选择目录。可通过 `invocationStore: createIndexedDBInvocationStore(databaseName)` 跨刷新保存执行回执，数据库名称按中心和设备区分。Node 可使用 `createFileInvocationStore`。同一调用回放已完成的结果，结果未知时由宿主核对。浏览器写入提交前复核版本，并串行处理 SDK 的同路径修改。外部编辑器可以独立修改文件。浏览器取得待新建文件的句柄后，如果内容未确认提交，回执返回 `code: "conflict", reason: "partial_create"`。先用 `local_read` 检查目标路径的文件内容和版本，再决定如何重试。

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

### Live2D 树洞 Demo

独立 Demo 复用 Browser SDK 和 Chat UI，使用自己的设备组。远程 Agents API 通过 `play_live2d_motion` 和 `play_live2d_motion_extra` 调用浏览器里的动作。工具回调会在动作开始后返回，最终文字回复由本机服务调用百炼非实时 TTS，浏览器播放 WAV 并按音量更新口型。

1. 从 [Live2D 官网](https://www.live2d.com/en/sdk/download/web/) 下载 Cubism 5 SDK for Web R4（Cubism Core 5.2）。将解压后的 `Core/live2dcubismcore.min.js` 和完整 `Samples/Resources/Haru/` 目录复制到同一个本地目录，作为 `COLLAB_LIVE2D_ASSET_DIR`。纹理、动作和 Core 都由本机加载。R5 的 Core 5.3 与当前渲染组件不兼容。示例资源与 SDK 适用各自的授权，请在官网查看许可。
2. 准备独立 PostgreSQL 数据库，并按启动命令提供百炼工作空间与服务端 API Key。

   ```bash
   pnpm --filter @openagentkit/collaboration-sdk... build
   export COLLAB_AGENTS_BASE_URL='https://<workspace_id>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'
   export COLLAB_LIVE2D_ASSET_DIR='/absolute/path/to/live2d-assets'
   export COLLAB_DEMO_DATABASE_URL='<PostgreSQL 测试库连接串>'
   # 从你的本地凭据配置注入 COLLAB_AGENTS_API_KEY 后启动
   pnpm --filter @openagentkit/collaboration-sdk demo:live2d
   ```

3. 打开终端输出的地址（默认 `http://127.0.0.1:8794/live2d/`），用一次性配对码连接。模型和动作就绪后才会开放发送。
4. 点击「开启语音」，输入「今天有点累，会议上一直很紧张，先听我说两句」。录屏时保留角色与聊天区域，可依次看到动作、文字回复与语音口型。也可以用下表逐个触发动作。

左侧「角色动作」显示正在播放的动作，以及当前对话最近四次执行。每条记录会从「播放中」变成「已播完」或「已切换」；动作结束后，当前动作回到「待机」。

Haru 官方素材共含 27 个动作文件。Demo 提供 8 个可调用动作，其中 4 个来自模型的 `TapBody` 配置，4 个来自本地动作素材。模型自带的 2 个 `Idle` 继续用于待机。旧会话可以继续用原来的四个动作，点击「新建对话」即可用到新增动作。

| 动作 | `motion` | 可以直接发送 |
| --- | --- | --- |
| 认真倾听 | `listen` | 今天开会很累。请先做「认真倾听」动作，再听我说。 |
| 轻轻歪头 | `comfort` | 我刚才被误解了，有点委屈。请做「轻轻歪头」动作（`motion=comfort`）。 |
| 点头鼓励 | `encourage` | 我明天想鼓起勇气汇报。请做「点头鼓励」动作（`motion=encourage`）。 |
| 沉思 | `reflect` | 我在两个选择之间犹豫。请做「沉思」动作（`motion=reflect`），陪我想一想。 |
| 挑眉惊讶 | `surprised` | 没想到我今天居然拿了一等奖！请做「挑眉惊讶」动作。 |
| 开心庆祝 | `happy` | 努力了好久，我终于通过面试了。请做「开心庆祝」动作。 |
| 低头片刻 | `downcast` | 今天告别了一位很重要的人。请做「低头片刻」动作，陪我安静一下。 |
| 轻轻摇摆 | `relax` | 我想慢慢放松。请做「轻轻摇摆」动作，带个轻松的节奏。 |

语音播放期间可暂停，播完可重播，刷新页面不会重播历史消息。语音服务出错后仍可收发文字。

默认使用 `qwen-audio-3.1-tts-flash` 和 `longanhuan_v3.1`。可通过 `COLLAB_LIVE2D_TTS_MODEL`、`COLLAB_LIVE2D_TTS_VOICE` 更换。TTS 默认复用 Agents API 的工作空间和 Key，也可分别配置 `COLLAB_LIVE2D_TTS_BASE_URL` 和 `COLLAB_LIVE2D_TTS_API_KEY`。用 `COLLAB_LIVE2D_UI_PORT` 和 `COLLAB_LIVE2D_CENTER_PORT` 调整本机端口，中心默认使用 `8795`。[百炼非实时 TTS 文档](https://docs.bailian.console.aliyun.com/zh/model-studio/non-realtime-tts-user-guide)

## 打包与验证

```bash
pnpm --filter @openagentkit/collaboration-sdk... build
pnpm --dir packages/collaboration-sdk pack --pack-destination /tmp
pnpm --filter @openagentkit/collaboration-sdk typecheck
pnpm --filter @openagentkit/collaboration-sdk test
```

为浏览器 E2E 配置 `COLLAB_TEST_DATABASE_URL` 及 `COLLAB_TEST_CHROME`（Chrome 可执行文件路径）。设置 `COLLAB_TEST_WEBMCP=1` 可在具备原生 API 的 Chrome 验证双注册。首次运行测试前构建协同中心及其依赖。E2E 使用模拟数据，覆盖配对隔离、多端同步、工具审批、离线续聊与重连。
