# 让百炼 Managed Agent 使用本地工具

在员工端打开一个可发送消息的会话，点击输入框旁的「本地工具」。你可以让远程 MA 阅读本机项目、
查询已安装的 MCP 服务，或按本地 Skill 的说明完成任务。桌面端内置执行进程，浏览器使用运行在同一台电脑上的 CLI。
Kit Server 负责校验会话和转交调用结果，本机无需配置百炼密钥。

**同一会话只在一个页面连接一台电脑，选择桌面端或浏览器其中一种。** 不同电脑之间没有共享执行记录，
同时开启可能重复执行。任务期间保持页面、网络和相应的本机进程在线。

## 先试一次只读调用

1. 准备一个只含测试文件的目录，在 `note.md` 写入一行容易核对的内容。请勿使用包含敏感信息的目录。
2. 在员工端选择由 Kit [新建并发布的 Agent](#发布时自动注册的两个-function)，打开新会话。
3. 桌面端点击「选择工作目录」。浏览器用户先按[启动 CLI](#启动-cli)连接电脑。勾选「读取文件」，点击「启用本地工具」。
4. 发送「请用本地工具读取工作目录里的 note.md，原样回复第一行」。核对答复与本机文件。
5. 若要测试写入，在当前回合结束后勾选「写入文件」并保存。让 MA 新建 `summary.md`。
   检查确认卡上的路径和文件全文，选择「允许一次」或「拒绝」，再核对实际目录。

### 选择工作目录

- Electron 中打开「本地工具」，点「选择工作目录」，在系统文件夹选择器里选项目根目录。选中后，面板会显示「工作目录 · 目录名」。换目录时先断开本机，再重新选择并启用。
- 普通浏览器的工作目录由 CLI 的 `--workspace` 决定。传入已存在的目录。`./demo` 相对于启动 CLI 时的当前终端目录，也可以直接传绝对路径。换目录时，用新的 `--workspace` 重启 CLI，再用新连接码连接。
- `README.md` 等文件参数相对于所选工作目录。比如工作目录为 `demo`，参数 `docs/notes.md` 指向 `demo/docs/notes.md`。

### 启动 CLI

使用 Node.js 24.11 或更高版本。以下示例假设体验页在 `http://localhost:5173`，
Kit Server 在 `http://localhost:8787`，待授权目录为当前路径下已存在的 `demo`。
有安装包时，在独立目录执行以下命令。

```bash
npm install ./openagentkit-local-tools-1.0.0.tgz
npx kit-local-tools start --origin http://localhost:5173 --server-origin http://localhost:8787 --workspace ./demo
```

浏览器面板提供从源码安装依赖、构建和启动的命令。在包含本机工具的 OpenAgentKit 源码仓库根目录执行。面板默认授权范围参数为 `--workspace .`，可换成任意已存在的项目目录。

```bash
pnpm install --frozen-lockfile
pnpm --filter @openagentkit/local-tools build
node packages/local-tools/dist/bin.js start --origin http://localhost:5173 --server-origin http://localhost:8787 --workspace ./demo
```

- `--origin` 使用浏览器地址栏中的协议、主机名和端口，不带路径。只接受 HTTPS 站点和本机 HTTP 开发地址。
  `--server-origin` 使用 Kit API 来源，前后端分开部署时请分别填写。可以从「本地工具」面板复制这两个参数。
- 在页面填写终端显示的 8 位连接码，点击「连接本机」。若浏览器询问是否允许页面访问本地网络，请先确认页面来源。
  CLI 只监听 `127.0.0.1:47329`。端口冲突时加 `--port 47330`，同时修改页面端口。
- 连接码限用一次，5 分钟后或输错 5 次后换码。请勿转发连接码。连接期间保持终端开启，按 Ctrl+C 退出。

### 添加 MCP 和 Skill

| 选择内容 | 桌面端 | CLI 启动参数 |
| --- | --- | --- |
| 本机 MCP | 「本地 MCP」标题右侧点「选择 MCP 配置」 | `--mcp-config /path/to/config.toml` 或 `--mcp-config /path/to/mcp.json` |
| 额外的 Skill 目录 | 「本地 Skill」标题右侧点「选择 Skill 目录」 | `--skills-dir /path/to/skills` |

导入配置后按工具勾选 MCP。支持 stdio 和本机回环地址的 Streamable HTTP。
配置用 JSON 的 `mcpServers` 或 TOML 的 `[mcp_servers.<名称>]`。stdio 填 `command` 和所需的 `args`，
Streamable HTTP 填已经启动的本机服务 `url`。Electron 在选好工作目录后、启用工具前导入配置。
CLI 启动时带上 `--mcp-config`，网页连接成功后才会发现工具。两端都要勾选工具再启用。
**发现工具时会启动所选配置中的 stdio 命令**，请先在本机检查来源、命令参数和环境变量。
用户主目录及工作目录下的 `.agents/skills`、`.codex/skills` 和 `.claude/skills` 会自动列入选择范围。
同名 Skill 按来源区分。启用后，MA 可按需读取 `SKILL.md`、引用文件及请求运行脚本。
在桌面端更换 MCP 配置或手动 Skill 目录后，请重新勾选该来源的工具。其他仍可用的勾选项保持不变。
完整配置示例和文件限制见[本地工具包说明](../packages/local-tools/README.md)。

### 接入 Freefall 桌面任务

macOS Apple silicon 上可在 OpenAgentKit 桌面端打开「本地工具」，为当前 MA 会话启用「Computer Use」。工作区工具与 Computer Use 使用各自的连接，同一会话一次启用一种。原生弹窗列出显示器的名称、分辨率和主屏幕标识，选一块后授权。任务到达后点击「查看授权」，在原生确认框核对任务全文、显示器及写入目标，再确认一次。浏览器和钉钉等应用窗口须位于所选屏幕。拔插显示器、改变显示配置或锁屏时，Kit 会结束当前授权与执行，继续使用时须重新选择。

桌面端首次启用时从桌面构建配置 `KIT_FREEFALL_RUNTIME_URL` 下载固定 ZIP，并按 `KIT_FREEFALL_RUNTIME_SHA256` 校验。发布工作流从同名的两个 GitHub Actions 仓库变量读取配置。两个变量均为空时安装包隐藏 Computer Use 开关，只填一个或格式无效会导致构建失败。ZIP 根目录包含 Freefall v0.3.0 的 `Freefall.app` 和签名的 `freefall-client`。客户端由 v0.3.0 源码应用 [显示器与动作限制补丁](../scripts/freefall-v0.3.0-locked-display.patch) 后构建。构建命令是 `swift build --package-path app -c release --product freefall-client`，在 Freefall 源码根目录执行。开发版可用 `KIT_FREEFALL_DEV_RUNTIME` 指向同样结构的本地目录。

启用前 Kit 核对 Freefall 支持锁定显示器与受限动作，并检查 macOS 权限。获准任务通过专用 Freefall Brain 的受限观察模式读取所选屏幕上已打开的内容。规划模型尝试点击、输入或发起其他系统动作时，执行链路会拒绝该操作。可选的 `send_dingtalk_self` 写操作须在确认前写明钉钉本人私聊名称和固定正文，桌面在确认前锁定已打开的本人私聊 ID。执行器在提交前再次核对私聊 ID、原生标题、显示器范围、空白输入框和发送按钮，按原内容提交一次，并回读消息。当前支持已打开且可取得稳定 ID 的阿里钉本人私聊。任意点击、其他会话、动态生成的发送正文和无法核实的控件均不可执行。停止或送达无法确认时不重发。

杭州天气使用 `send_hangzhou_weather_dingtalk_self`。任务预先绑定接收人、显示器与步骤，正文由 Kit 从中国天气网杭州城市查询页和当日预报生成，只包含日期、天气、气温和来源。Freefall 在同一显示器上切换到已绑定的本人私聊，检查已加载消息中是否有同日杭州预报。发现重复时回填 `already-delivered`，新消息通过私聊回读后回填 `delivered`。指定 `verify_only: true` 时，确认框和 Freefall 执行器都会将本次任务限制为查重，找不到同日消息也禁止发送。旧运行时缺少查重能力时停止。

Freefall v0.3.0 可作为本机 MCP 执行器。Freefall 进程负责抓取所选应用的画面和执行操作，Kit 将任务终态和文本摘要回填到原 MA 调用。
先用独立的测试应用或浏览器窗口，确认其中只有允许发给模型的内容。Freefall 的规划模型会收到所选应用画面，MA 会收到文本摘要。

1. 从 [Freefall v0.3.0](https://github.com/walidboulanouar/freefall/releases/tag/v0.3.0) 安装 Freefall。创建专用本机 Brain，
   让一个 Freefall App 连接它。按 Freefall 指引手动授予 macOS 屏幕录制、辅助功能和输入监控权限。
   在 App 中启用 Private 模式并选定测试应用，保留 Freefall 本身的敏感操作确认。
2. 若使用百炼作为 Freefall 的规划模型，将以下内容保存为单独的本机 Freefall 配置。将 URL 换成 API Key 所在地域的
   [OpenAI 兼容 Base URL](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope)，
   从密钥管理环境将获准的模型 API Key 注入 Freefall Brain 的 `DASHSCOPE_API_KEY`。

   ```toml
   provider = "openai-compatible:qwen3.8-flash"
   decider = "local"
   log_sessions = false

   [base_urls]
   openai-compatible = "https://dashscope.aliyuncs.com/compatible-mode/v1"

   [keys]
   openai-compatible = "DASHSCOPE_API_KEY"
   ```

   ```bash
   freefall serve --host 127.0.0.1 --port 8875 --config /path/to/freefall.toml --only-named-hosted
   ```

3. 在 Freefall App 的 Brain 设置中连接 `ws://127.0.0.1:8875/v1/session`。另存一份 Kit 本机 MCP 配置，选用以下内容。用已安装的 CLI 绝对路径替换 `command`。

   ```toml
   [mcp_servers.freefall]
   command = "/path/to/freefall"
   args = ["mcp"]
   freefall_mode = "background"

   [mcp_servers.freefall.env]
   FREEFALL_PORT = "8875"
   ```

4. 在 Kit 导入这份 MCP 配置，勾选「Freefall」，只为当前 MA 会话启用本地工具。使用逐次确认模式。
   发一条范围明确的指令，例如「在已共享的测试应用，搜索测试词 OAK-42，返回结果标题」。允许这次调用后观察 Freefall，
   并直接检查目标窗口的结果标题。Freefall 返回的 `completed` 是执行器报告。

`freefall_mode` 只暴露一个任务工具，接受任务文本，模式由本机配置决定。可选 `dry-run`（模拟）、
`guide`（讲解）或 `background`（在目标应用内发送输入）。Freefall Brain 和 MCP 工作区各用独立配置，
配置文件中不保存模型密钥。`background` 和 `guide` 需要一个已连接的 Freefall App 或无头客户端。
Kit 停止或断开时会尝试停止 Freefall，并禁止重发同一调用。停止命令作用于整个 Freefall 会话，联调时须专用一个 Brain，
期间仅从当前 Kit 会话发起任务。若连接断开且无法回读，请直接在 Freefall 停止，并核对已发生的动作。
中断成功后百炼会记录中断回执，Kit 丢弃该次调用尚未回填的桌面结果。
`needs_input` 表示 Freefall 等待补充信息，应先从任务摘要取回问题，在下一轮继续。

#### 使用无头客户端

Freefall 源码支持构建 macOS 的 `freefall-client`。先用其 `doctor` 命令核验当前运行环境的录屏、
辅助功能、输入注入和输入监听。然后用这个客户端代替上述 Freefall App，同一个 Brain 只连接一个客户端。
以下命令只共享 Freefall 源码自带的独立 `FixtureApp` 测试窗口。

```bash
app/build/freefall-client connect --brain ws://127.0.0.1:8875/v1/session --mode background --capture app --target-app FixtureApp --confirmations on
```

保持无头客户端和 Brain 运行，Kit 继续使用同一份 MCP 配置。独立验收时用
`app/build/freefall-client read --app FixtureApp --id result-label` 回读窗口结果，再核对 MA 回填和会话终态。

### 百炼模型广场只读助手

模型广场演示提供本机 MCP 工具 `inspect_bailian_model`，沿用上述会话授权与回填。演示在 macOS 创建独立的 WebKit
窗口，使用不持久化的浏览数据，只允许导航到百炼北京的模型广场和模型详情。它使用真实搜索结果进入详情，并从页面确认
API 代码示例标签已选中后返回模型 ID、标题和 API 协议。模型广场的通用视觉操作可单独通过 Freefall 演示。

在有 Swift 工具链的开发机上安装仓库依赖，然后在本机 MCP 配置中加入以下条目。

```toml
[mcp_servers.bailian-market]
command = "/path/to/node"
args = ["/path/to/OpenAgentKit/scripts/freefall-model-market-mcp.mjs"]
```

导入后按会话启用 `bailian-market / inspect_bailian_model`。可发送「在北京模型广场搜索 qwen3.8-flash，
打开详情并把 API 代码示例切到 DashScope，告诉我模型 ID 和所选协议」。核对结果路径
`/cn-beijing/model/market/detail/qwen3.8-flash` 和所选协议 `DashScope`。
也可在仓库根目录直接运行 `sh scripts/freefall-model-market.sh qwen3.8-flash DashScope` 检查浏览窗口及回读。

### 中文软件陪练

使用独立的 `FixtureApp`，将 Kit 配置里的 `freefall_mode` 设为 `guide`。启动无头客户端时启用
`--mode guide --capture app --target-app FixtureApp`。需要本机语音时加 `--tts system`，Brain 可设置
`FREEFALL_STT_LANGUAGE=zh` 以明确讲解语言。通过 Kit 发送文字请求，让 Freefall 讲解当前搜索结果、搜索框和
Search 按钮的位置，再把下一步交给用户。独立检查结果标签和搜索框仍保留原值。

需要演示一个操作时，在结束讲解回合后重新用 `background` 配置连接，并逐次授权。用一个新的测试词演示搜索，
直接回读结果标签。验证接管时在运行中停止，并回读 Freefall 终态与窗口状态。

### 从演示生成模型广场 Skill

以下示例把获准演示的实际页面轨迹与口述转写转换为一个本机 Skill。转换检查搜索、打开详情和选中标签三个观测，
提取模型 ID、API 协议以及回放时的完成条件。原口述转写仅用于确认步骤顺序。

```bash
sh scripts/freefall-model-market.sh qwen3.8-flash DashScope > market-trace.json
node scripts/freefall-model-market-skill.mjs market-trace.json narration.txt ./market-skills
```

在 Kit 的本地工具面板选择生成 Skill 的父目录 `market-skills`，同时启用 `inspect-bailian-model-market` 和
`bailian-market / inspect_bailian_model`。请 MA 先读取 Skill，再使用 `qwen4-max` 和 `Anthropic` 回放，
核对模型详情路径、协议和同一 MA 调用的回填。Skill 依赖当前会话明确授权的模型广场工具。

## 发布时自动注册的两个 Function

管理员在 Kit 管理端创建 Agent，查看 YAML 资源批次的发布计划，再显式确认发布。
SDK 向百炼发起创建请求时，Kit 会保留原有工具和配置，自动追加下列两个 Function。
无需编辑 YAML、添加工具或修改 Agent 指令。发布完成后按原流程上架相应模版。

| Function | 用途 |
| --- | --- |
| `kit_local_catalog` | 以 `{}` 查询当前连接授权的工具，返回包含工具名、说明和参数结构的 `{tools}` |
| `kit_local_call` | 用 `{name,arguments}` 请求执行已选工具。例如读取文件时，参数为 `{"name":"kit_local_read","arguments":{"path":"note.md"}}` |

发布只注册入口，不会连接个人电脑、发现本机工具或授予执行权限。只有成员主动连接本机、勾选并启用后，
MA 才能得到本次授权的清单。具体调用还要通过本机权限检查。

只有通过 Kit 新建并发布的 Agent 会自动注册这两个入口。已有 Agent、历史版本和已有会话不会自动升级。
缺少这两个入口的 Agent 可以继续普通聊天。需要使用本地工具时，请切换到通过新版 Kit 新建并发布的版本。勾选、调整和断开都不会修改远端会话的工具配置。

## 逐次确认与全自动

| 已勾选的本地工具 | 默认行为 |
| --- | --- |
| 读取文件、列出目录、查找文件、搜索文本、读取 Skill 说明和引用文件 | 直接执行 |
| 写入或编辑文件、运行终端命令、调用 MCP、执行 Skill 脚本 | 每次调用都在聊天里确认 |

例如，MA 请求调用 `inventory / lookup_stock` 时，确认卡会显示本次查询的 SKU 等参数。
点「允许一次」才会执行这次查询，点「拒绝」则跳过。下次查询会再次询问。

希望当前会话后续直接执行时，打开输入框旁的「本地工具」，勾选允许使用的工具，打开「全自动」。
点击「启用本地工具」或「保存更改」，再点「确认启用全自动」。如果回合还在进行，等回合结束后再调整。
全自动仅对当前会话的本机连接和已勾选的工具生效。切换会话、退出、断开或状态核验失败后恢复默认模式。
云端工具继续按原有规则审批。

## 权限与断开

- 文件工具限定在工作区内。写入会创建文件或替换全文，编辑仅替换一处唯一匹配的原文。
- 终端、MCP 和 Skill 脚本以当前系统账号运行，可能访问工作区以外的文件或网络。
  工具说明和结果会送到远程 MA，请确认可以共享。
- 审批期间若停止失败，Kit 会核对待办。原请求仍有效时，可以继续允许或拒绝。若提示执行结果未知，请先核对本机是否已发生变更。
- 「断开本机」立即释放连接并撤销本次授权，Agent 上的两个固定入口保持不变。
- 如果显示「待重连」，重新连接并选择本次允许使用的工作区和工具。若操作中断或回填结果未知，先核对文件或外部系统，
  再点「重新检查状态」。停止操作无法撤销已经发生的写入。本机记录调用身份摘要和执行状态，不持久保存工具返回的正文。
