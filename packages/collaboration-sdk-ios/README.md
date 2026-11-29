# iOS 协同 SDK

`OpenAgentKitCollaboration` 是无头 Swift Package，适用于 iOS 16+。通过协同中心配对、订阅 Session、收发消息，以及在 iOS 上提供原生工具。PC 侧复用现有 OpenAgentKit Chat UI。

## 接入 Swift Package

在 Xcode 中将本目录作为本地 Package 添加，或在另一个 Swift Package 的 `dependencies` 中通过 `.package(path: ".../collaboration-sdk-ios")` 声明。选用 `OpenAgentKitCollaboration` product。

```swift
import Foundation
import OpenAgentKitCollaboration

let endpoint = URL(string: "https://center.example.com")!
let support = try FileManager.default.url(
    for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
)
let client = try CollaborationClient(
    endpoint: endpoint,
    credentials: KeychainCredentialStore(service: "com.example.collaboration", endpoint: endpoint),
    journal: FileInvocationJournal(root: support.appendingPathComponent("Invocations", isDirectory: true))
)
if try await client.restore() == false {
    try await client.pair(code: pairingCode, label: "我的 iPhone")
}
try await client.replaceTools([
    ToolDefinition(
        name: "device_info",
        description: "读取当前设备的演示标签",
        parameters: ["type": .string("object"), "additionalProperties": .bool(false)],
        approval: false
    ) { _ in .object(["label": .string("iPhone")]) }
])
try await client.start()
```

- 每个客户端使用一份设备凭证，示例用 Keychain 按中心地址隔离。宿主进入后台调用 `disconnect()`，回到前台按需调用 `start()`。连接异常时 SDK 自动重连并重新登记当前工具列表。
- `listSessions`、`createSession`、`sessionDetails`、`listItems`、`sendMessage`、`cancelTurn`、`getCommand` 需要 `chat` 权限。通过 `selectSession` 设置订阅，使用 `events` 接收连接、会话和增量通知，收到 reset 后重读详情和历史。一个客户端的 `events` 由一个协程消费。修改工具全量清单或切换订阅会重新建立运行时连接。
- 工具回调需要 `tools` 权限。持久化日志在执行前记录 invocation，重连时只补交已保存结果。遇到结果未知的调用会返回错误。凭证与回执日志保存在本机，应用结束使用时调用 `disconnect()`。

## PC 读写 iOS 文件 Demo

### 构建并启动

需要 Xcode（包含 iOS Simulator Runtime）和 XcodeGen。先启动 [PC Chat UI 与手机 Demo](../collaboration-sdk/README.md#pc-chat-ui-与手机)。使用真实百炼 Agents API 时，在协同中心进程环境配置百炼地址和 API Key。Demo 的 iOS 文件端使用终端输出的独立 `tools` 配对码。

在本目录执行以下命令，并在 Xcode 中选择已安装的 iPhone 模拟器后点运行：

```bash
xcodegen generate
open CollaborationDemo.xcodeproj
```

模拟器 Debug 使用本机中心地址（默认 `http://127.0.0.1:8793`）和 Xcode 的模拟器签名，以便使用 Keychain。真机需要可达的 HTTPS 中心、可达的管理入口和正常的 App 签名。应用安装在设备上时将 `localhost` 解析到设备自身。

### 演示流程

1. 在 iOS App 输入中心地址和 iOS 配对码，保留 `AgentDemo`，点击「开启文件工具」。等到页面显示「文件工具在线」。
2. 在 PC 打开 `/pc/?device=ios`，用 PC 配对码配对。新建会话并点「读取交接记录并写回待办」。中心在首条消息时登记组内在线工具。
3. 在 PC 核对 `write_text` 的文件名和内容，点击「批准」。查看 PC 回答和 iOS App 的最近操作。
4. 在 iOS「文件 → 我的 iPhone → OpenAgentKit → AgentDemo」找到并打开 `待办清单-iOS.md`。切换到文件 App 后工具离线，PC 仍可用原 Session 继续聊。回到 Demo App，它会重新登记工具，可以在原 Session 再读刚写回的文件。

示例会在 App 的 Documents 下创建 `AgentDemo/交接记录.txt`。也可以先停止工具，再通过系统选择器授权其他文件夹，以选中的目录为根。工具支持列出第一层、读取和新建 UTF-8 的 `.txt` / `.md`，最大 16,000 字节。写入需 PC 审批，且只能新建未占用的文件名。iOS 将普通后台 App 挂起，Demo 在切入后台时主动断开运行时连接，回到前台后恢复。 [Apple 目录访问](https://developer.apple.com/documentation/uikit/providing-access-to-directories) · [Apple 后台生命周期](https://developer.apple.com/documentation/uikit/preparing-your-ui-to-run-in-the-background)

## 验证

```bash
swift test
xcodegen generate
xcodebuild -project CollaborationDemo.xcodeproj -scheme CollaborationDemo \
  -destination 'platform=iOS Simulator,name=<iPhone 模拟器名称>' build
```

Swift 测试覆盖持久化调用记录、未知结果和回执回放。模拟器 UI 测试 `DeviceDemoTests` 需要在中心生成一次性 iOS 配对码，同时在 PC 调用并批准写入。通过 Xcode 测试进程环境提供 `OAK_IOS_TEST_CENTER`、`OAK_IOS_TEST_PAIR_CODE` 和一个未占用的 `OAK_IOS_TEST_FILE`。命令行用 `TEST_RUNNER_` 前缀注入这些变量。测试验证 iOS 收到写入回执和前台恢复连接。设置 `OAK_IOS_TEST_VERIFY_READBACK=1` 后，测试还等待 PC 在原 Session 读回同一个文件。
