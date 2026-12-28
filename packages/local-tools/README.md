# OpenAgentKit 本机工具

`@openagentkit/local-tools` 是运行在用户电脑上的 Node.js 工具包。它发现文件、终端、MCP 和 Skill 能力，按当前会话绑定用户授权的工具，执行前检查权限与确认状态，并返回经过清理的结果。Electron 执行进程与本机 CLI 共用这套实现。

## 模块边界

```mermaid
flowchart TD
    MA[百炼 MA] <-->|Function 调用与回填| Server[Kit Server]
    Server <-->|已核验待办与执行结果| Web[Kit 员工页与 SDK]
    Web -->|Electron 受限 IPC| Desktop[Electron 执行进程]
    Web -->|同机 HTTP| CLI[本机 CLI]
    Desktop --> Runtime[createLocalTools]
    CLI --> Runtime
    Runtime --> Catalog[目录发现与展示摘要]
    Runtime --> Binding[会话白名单与执行前检查]
    Runtime --> Run[执行、取消、去重与输出清理]
```

| 代码 | 职责 |
| --- | --- |
| [`catalog.ts`](src/catalog.ts) | 汇总本机能力，生成面板展示的目录与发现诊断，管理 MCP 连接。 |
| [`binding.ts`](src/binding.ts) | 把已选目录项转换成会话白名单、Function 声明和需确认的调用名。执行前检查会话、工具及确认状态。 |
| [`write-target.ts`](src/write-target.ts) | 复核受保护轮次的工具、目标路径与逐次批准，在同一绑定内按轮次锁定文件。 |
| [`index.ts`](src/index.ts)、[`ledger.ts`](src/ledger.ts) | 校验宿主请求，串行调度发现与执行，管理超时、取消和去重，返回经过清理的结果。 |

Kit 对七项文件和终端工具分别注册独立 Function。已选 MCP、Skill 使用 `kit_local_catalog` 和 `kit_local_call`。Kit Server 核验远端待办并按原 `call_id` 回填，SDK 处理聊天里的审批和宿主调用。浏览器通过宿主连接访问本机，`createLocalTools()` 在 Node 执行进程内调用。[会话授权及回填流程](../../docs/protocol.md#本机-function-调用)

[固定工具直调](../../docs/protocol.md#固定工具直调)沿用原绑定与审批，不需要先查清单。

跨设备的 [`run_local_agent` 委派](../../docs/interfaces.md#独立宿主的本机-agent-委派)由独立宿主通过[设备 SDK](../device-sdk/README.md)处理，启用本包不会注册设备或自动接单。

## 对外接口

| 接入方式 | 入口 | 调用方 |
| --- | --- | --- |
| Node.js ESM | 从 `@openagentkit/local-tools` 导入 `createLocalTools`，可同时导入类型 `LocalToolsOptions` 和 `LocalTools` | Electron 的独立执行进程等可信本机代码 |
| 命令行 | `kit-local-tools start --origin <WebUI Origin> --workspace <目录>`，其余参数见[使用 CLI](#使用-cli) | 普通浏览器场景下的本机用户 |
| CLI 回环 HTTP | `POST /connect` 接收 `{ code }` 并返回 `{ token }`。随后用 `Authorization: Bearer <token>` 向 `POST /rpc` 发送宿主操作，成功时返回 `{ data }` | 已授权来源的同机 Kit WebUI |

### Node.js 运行时

`createLocalTools(options: LocalToolsOptions): Promise<LocalTools>` 创建一个运行时。`LocalTools` 提供 `request(input: unknown): Promise<unknown>` 和 `close(): Promise<void>`。`workspace` 必填，须为已存在的目录。可用 `mcpConfig` 传入 MCP 配置文件，用 `skillsDir` 添加 Skill 目录。`stateDir` 指定去重记录位置，默认 `~/.openagentkit/local-tools`。`serverOrigin` 用于区分不同服务来源的去重记录。

`request()` 按 `op` 分派并校验入参。Electron 和 CLI 使用同一组运行时操作。

| `op` | 参数 | 返回及状态变化 |
| --- | --- | --- |
| `list` | 无 | `{ workspace, tools, diagnostics, issues }`。`workspace` 是目录名，`tools` 用于面板展示和选择扩展。刷新发现会撤销旧绑定。 |
| `bind` | `sessionId`、`ids`、`automatic` | 用 `list` 返回的目录项 ID 建立绑定，返回 `{ bindingId, tools, confirm, inferredWriteProtection: true }`。`tools` 是本次获准的 Function 声明，`confirm` 是默认需要逐次确认的调用名。重新绑定时旧授权失效。 |
| `execute` | `sessionId`、`bindingId`、`approved`、`call`、`turnEventId?`、`writeTarget?` | 在请求顶层传入本次绑定的 `bindingId`。`call` 包含 `name`、`arguments`、`request_event_id`、`call_id` 和可选的 `session_thread_id`。按已授权的调用名执行并返回 `{ output, is_error }`。 |
| `cancel` | `target?` | 取消匹配的本机操作，返回 `null`。普通 CLI 沿用无参数取消。 |
| `disconnect` | 无 | 关闭当前运行时、撤销绑定并释放 MCP 连接，返回 `null`。Node 调用方也可直接 `await close()`。 |

Skydive 专用宿主可以在 `bind` 结果中额外返回 `scopedCancellation: true`。协商成功时，`execute` 须传入原轮的 `turnEventId`。停止整轮的 `cancel.target` 为 `{ bindingId, sessionId, turnEventId }`，定向中断另加 `call: { request_event_id, call_id, session_thread_id? }`。这些值来自原始受理与调用记录，不能取自模型参数。未匹配的取消请求不影响其他任务，`null` 回执本身不证明指定任务已停止。查询状态、读取清单或重放缓存结果不会改变原任务归属。断开连接会清理整个绑定。

CLI 的 `/rpc` 另外接收 `ping` 用于探活。`bind.ids` 使用面板里的目录项 ID，`execute.call.name` 使用绑定后返回的 Function 名。比如面板的 `read` 绑定后得到 `kit_local_read`。`approved` 由宿主在核验当前调用和用户决定后传入。

员工页将基础七项与选中的扩展合并后提交。每次 `bind` 接收 1 至 256 个目录项 ID。
Node 调用方仍须显式传入 `ids`，只传 `["read"]` 就只授权读取。运行时不会替旧客户端添加写入、命令或扩展权限。

默认沿用普通工具授权。启用[本轮写入保护](../../docs/local-tools.md#本轮写入保护)时，SDK 在每次执行的顶层携带
用户消息事件 ID `turnEventId` 与 `writeTarget: {location,path?,source?}`。两者由 SDK 核实，不能取自模型参数。
同一绑定首次处理受保护轮后，后续普通轮也须传入各自的 `turnEventId`。同轮不能移除或更换已记录的目标。
运行时在去重账本之前复核限制，跨线程锁定单个文件，换绑清除内存中的选择。

自动判断的目标带 `source: "inferred"`，同轮不得移除或变更来源。SDK 核验已绑定宿主的 `inferredWriteProtection` 能力，
旧宿主缺少此能力时须升级并重新连接。推断为本机时，发送前必须已连接并授权本机写入或编辑工具。
推断为 `confirm` 时禁止直接写入，推断为 `local` 时即使已有精确路径并启用自动执行，每次仍须核对用户批准。

受保护轮仅允许已授权的固定文件工具。`cloud` 和 `none` 禁止本机写入。仅手动选择 `local` 且指明相对文件路径时首笔才可沿用自动执行，
未指定路径或手动选择 `confirm` 时每次写入都须 `approved: true`。受保护轮不能调用终端、MCP 或 Skill。

同一绑定、轮次和已锁定路径下，最近一次成功保存的相同全文不会再次写入。新内容或中间有编辑时须再次批准，原调用的去重身份保持不变。宿主不会为防重读取额外文件。
本机运行时不控制云端写入，须配合已核实工具权限的独立 Agent 使用。

每次成功绑定都会生成新的随机 `bindingId`，即使会话、目录和工具相同。该标识只在本机连接的内存中保存，不写入日志、远端清单、回填或去重记录。执行请求缺少标识或标识已失效时，运行时拒绝请求。SDK 需核实远端待办属于本次绑定，不能给旧请求换上新标识重试。刷新目录、重新绑定或断开会清除内存中的回执正文，已有的磁盘去重记录仍生效。请配套更新员工页和 CLI 或桌面端。

下面是一个完整的只读示例。先在 `./demo` 中准备 `README.md`。

```js
import { createLocalTools } from "@openagentkit/local-tools";

const localTools = await createLocalTools({ workspace: "./demo" });
try {
  await localTools.request({ op: "list" });
  const { bindingId, tools } = await localTools.request({
    op: "bind",
    sessionId: "demo-session",
    ids: ["read"],
    automatic: false,
  });
  const result = await localTools.request({
    op: "execute",
    sessionId: "demo-session",
    bindingId,
    approved: false,
    call: {
      request_event_id: "demo-event",
      call_id: "demo-read",
      name: tools[0].name,
      arguments: { path: "README.md" },
    },
  });
  console.log(result.output);
} finally {
  await localTools.close();
}
```

## 使用 CLI

使用 Node.js 24.11 或更高版本。拿到本包的 npm 压缩包后，在任意独立项目执行以下命令。

```bash
npm install ./openagentkit-local-tools-1.0.0.tgz
npx kit-local-tools start --origin http://localhost:5173 --server-origin http://localhost:8787 --workspace ./demo
```

将 `./demo` 换成已存在且愿意共享的工作区目录。`--origin` 填浏览器地址栏的页面来源，包含协议和端口，只接受 HTTPS 或本机 HTTP。`--server-origin` 填 Kit Server 的来源，省略时使用页面来源。跨 WebUI 和桌面端使用同一套服务时，保持该值一致以复用本机去重记录。

服务只监听 `127.0.0.1:47329`。端口被占用时可加 `--port 47330`，并在页面填写同一端口。在页面的本地工具设置中输入终端显示的 8 位连接码，连接后核对目录，再点「启用本地工具」。连接码 5 分钟内有效，输错 5 次或断开连接后换码。一个 CLI 同时只接受一个连接，认证令牌仅保存在内存，30 分钟无请求后失效。请勿在共享屏幕上展示连接码。按 Ctrl+C 停止 CLI。

## 可授权的能力

员工页一次启用下表前三行的七项工具，MCP 和 Skill 各自按需勾选。只连接本机不会授权执行。
旧连接保留原授权范围。要启用新的七项组合，请断开后重新连接并启用。

| 能力 | 默认确认方式 | 访问范围 |
| --- | --- | --- |
| `read`、`list`、`glob`、`grep` | 启用后可自动读取 | 工作区相对路径，目录默认为 `.`，路径分隔符为 `/`。搜索按字面文本匹配，支持 glob 筛选 |
| `write`、`edit` | 逐次确认 | `write` 在已有目录中新建文件或替换全文，`edit` 仅替换唯一匹配的一处文本 |
| `shell` | 逐次确认 | macOS 和 Linux 使用 `/bin/sh`，Windows 使用 PowerShell，初始目录为工作区 |
| MCP | 按工具勾选并逐次确认 | 用户显式导入的 stdio 服务或本机 Streamable HTTP 服务 |
| Skill | 勾选后可读取，脚本逐次确认 | 按需读取 `SKILL.md` 和相对引用，运行该 Skill 的 `scripts/` 下受支持的脚本 |

本轮自动和当前会话自动需单独开启并确认，仅对相应时段内已授权的能力生效，仍受本轮写入保护限制。切换会话或断开后需要重新授权。文件工具会拒绝越界、链接及常见敏感路径。Shell、脚本与 MCP 使用操作系统账户权限，可能访问工作区外的内容、修改文件或发起网络请求。请只启用可信能力，仔细检查执行参数。工具结果会通过 Kit 返回远程 MA。常见密钥格式和本地配置值会被遮蔽，无法自动识别所有敏感业务数据。

文本文件上限 512 KiB，单次返回最多 24 KiB。搜索最多遍历 5000 个目录项、返回 200 条，文本搜索最多检查 200 个文件。单次执行通常以 60 秒为限。超时、断开或取消不保证撤销已发生的写入或外部操作，请先在本机核对。`~/.openagentkit/local-tools` 存放按服务来源、会话、线程、请求事件和调用 ID 区分的去重记录，仅含摘要和状态。进程重启后不自动重跑已有记录。

## 导入 MCP 和 Skill

`--mcp-config /path/to/mcp.json` 可指定以下结构。只导入可信的配置，页面读取可用工具清单时就会启动已启用的 stdio 命令。请使用绝对命令路径或确保命令在 PATH 内。仅已勾选并授权的扩展会出现在远端查询的清单中。

```json
{
  "mcpServers": {
    "notes": { "command": "node", "args": ["/path/to/notes.mjs"] },
    "calendar": { "url": "http://127.0.0.1:9000/mcp" }
  }
}
```

也可通过 `--mcp-config /path/to/config.toml` 加载 TOML。需要凭据时优先引用本机环境变量名。

```toml
[mcp_servers.notes]
command = "node"
args = ["/path/to/notes.mjs"]
env_vars = ["NOTES_KEY"]

[mcp_servers.calendar]
url = "http://127.0.0.1:9000/mcp"
bearer_token_env_var = "CALENDAR_TOKEN"
```

MCP 的常用开关（如 `NO_COLOR=1`、`CI=false`）不会导致同样的数字或文字在工具结果中被遮蔽。凭据、请求头和未识别的环境变量仍按敏感配置处理。

已授权的 MCP 声明包含本机服务名、操作名、用途和脱敏后的输入参数结构。Skill 声明提供来源和用途，正文与引用按需读取。MA 根据任务自行决定是否先读项目规则。本机扩展通过清单发现并由 `kit_local_call` 调用。

MCP 和 Skill 的调用名由类型前缀和稳定的身份摘要组成。使用当前绑定返回的完整 `name`，不要按显示名拼接或沿用旧清单。不同来源的同名操作独立授权。若清单中有重复的调用名，冲突项会被排除，其他工具仍可使用。

自动发现用户主目录和工作区下的 `.agents/skills`、`.codex/skills` 与 `.claude/skills`。用 `--skills-dir /path/to/skills` 手动添加一个 Skill 或包含多个 Skill 的父目录。读取和运行脚本的工具说明会标明来源，例如 `demo（用户.agents）`、`demo（项目.agents）` 和 `demo（手动）`，方便 MA 区分同名 Skill。来源标签不含本机绝对路径。

每个 Skill 需包含 `SKILL.md`。脚本支持 Python、Node.js、Shell 和 Windows PowerShell 文件，相应解释器须已安装。执行脚本时初始目录为当前工作区。

## 在源码仓库验证

从仓库根执行，安装探针使用隔离目录和临时回环端口，覆盖连接、工具绑定、文件读取和断开换码。

```bash
pnpm --filter @openagentkit/local-tools typecheck
pnpm --filter @openagentkit/local-tools test
pnpm --filter @openagentkit/local-tools build
pnpm --dir packages/local-tools pack --pack-destination "$PWD/.scratch/local-tools-install"
npm install --prefix .scratch/local-tools-install/probe --ignore-scripts --no-audit --no-fund .scratch/local-tools-install/openagentkit-local-tools-1.0.0.tgz
node packages/local-tools/tests/installed.mjs .scratch/local-tools-install/probe
```

本机测试使用本地 MCP 服务和临时文件，不涉及真实 MA 调用。
