# Android 协同 SDK

Kotlin SDK 可以将 Android App 接入 [OpenAgentKit 协同中心](../collaboration-center/README.md)，在同一设备组内同步会话、收发消息和提供原生工具。宿主负责界面、Android 权限和服务生命周期。

## 构建与安装

需要 JDK 17 和 Android SDK Platform 36。项目最低 API 为 26，演示 App target SDK 为 36。

```bash
cd packages/collaboration-sdk-android
./gradlew :demo:assembleDebug :sdk:packageMavenRepository
adb install -r demo/build/outputs/apk/debug/demo-debug.apk
```

SDK 包在 `sdk/build/distributions/collaboration-sdk-android-0.1.0-maven.zip`。解压后将目录作为 Maven 仓库加入独立 Gradle 项目的 `dependencyResolutionManagement.repositories`，并保留 `mavenCentral()` 和 `google()`。

```kotlin
dependencies {
    implementation("dev.openagentkit:collaboration-sdk-android:0.1.0")
}
```

仓库 ZIP 包含 AAR、POM、Gradle Module Metadata 和源码包。通过 Maven 坐标解析 Kotlin 协程与 OkHttp 依赖。

## 接入

```kotlin
val client = CollaborationClient(
    endpoint = "https://collaboration.example.com",
    credentials = EncryptedCredentialStore(File(filesDir, "collaboration-device"), "oakit-collaboration"),
    journal = InvocationJournal(File(filesDir, "collaboration-journal")),
)
if (!client.restore()) client.pair(pairingCode, "Android")
val sessionId = client.listSessions().firstOrNull()?.id ?: client.createSession().id
client.selectSession(sessionId)
val commandId = UUID.randomUUID().toString()
client.sendMessage(sessionId, commandId, "继续这个会话")
```

- `currentDevice`、`connectionState`、`currentSession` 和 `lastError` 是 `StateFlow`。一个客户端选择一个活跃会话供 UI 订阅。`listItems` 可查询其他会话分页历史。
- Host 用 `replaceTools` 提交完整登记表。每个 `ToolDefinition` 包含 JSON Schema、审批策略和挂起回调。带写操作的工具可开启 `connectionBound`，使未开始的操作只能发给最初选中的连接。中心会在 `ready.capabilities` 宣告支持。
- 会话消息投递不明确时，用之前的 `commandId` 调用 `getCommand`。SDK 按 `invocationId` 保存工具执行占位和结果，重连补已完成回执。调用结果未知时先核对目标状态。
- Host 可用 `disconnect` 停止连接，再用 `reconnect` 恢复。设备撤销或更换时使用 `forgetDevice` 清理本地凭证。客户端不再使用时调用 `close`。
- 建议为每个中心保存独立设备凭证，将凭证与调用日志留在 App 私有存储。后台在线需由宿主 App 显式开启可停止的前台服务。Android 失去网络连接时，其他聊天端可在原 Session 继续对话。

## 电脑读写 Android 文件 Demo

1. 参照 [PC Chat UI 与手机](../collaboration-sdk/README.md#pc-chat-ui-与手机)启动协同中心与 PC Chat UI，配置真实百炼 Agents API。PC 和 Android 各用独立的一次性配对码。Android 配对码包含 `chat` 和 `tools`。
2. 模拟器的中心地址为 `http://10.0.2.2:8793`。USB 真机可运行 `adb reverse tcp:8793 tcp:8793` 后填 `http://127.0.0.1:8793`。这两个本机 HTTP 地址仅对 Debug App 开放。公网接入使用 HTTPS。
3. 在 Android 新建 `AgentDemo` 文件夹，放入 UTF-8 的 `交接记录.txt`。通过 App 的系统选择器授权这个文件夹，开启后台工具并锁屏。系统通知提供停止入口。切换协同中心前，先停止后台工具，再清除本机设备凭证并重新配对。
4. 在 PC Chat UI 新建会话，点击「读取交接记录并写回待办」或直接输入请求。中心在首条消息发出时将已在线的 Android 工具登记为 function。检查待审批卡片里的设备、路径和文字，点击「批准 write_text」。也可以发送「只读 Android 授权目录下的交接记录.txt」。
5. 在 Android 系统文件管理器打开 `待办清单.md`，选择「OpenAgentKit 文本预览」并核对实际写回内容。打开 Android App，刷新会话列表，进入 PC 正在看的会话并续聊。
6. 停止后台工具或关闭手机网络，PC 在原 Session 纯聊并验证文件工具不可用。恢复手机网络或重新开启工具后，在原 Session 发起一次新操作。`待办清单.md` 存在时可发送「执行安卓文件，写回 待办清单2.md」避免同名冲突。

Demo 工具通过 Storage Access Framework 访问明确授权的目录，路径为相对路径。支持列目录、读取 UTF-8 的 `.txt` / `.md`，以及经审批创建同类文件。输入文件上限为 16,000 字节，列表上限为 100 条。读取内容作为工具结果交给云端 Agent。建议演示只选包含样例数据的文件夹。

## 权限与文本边界回归

测试通过 Android 系统文件选择器拿到真实目录授权，再直接调用 Demo 登记的原生文件工具。使用专用 `Documents/AgentBoundary` 目录，测试末尾依次撤销这个目录的写权限和读权限。

```bash
./gradlew :demo:assembleDebug :demo:assembleDebugAndroidTest
adb install -r demo/build/outputs/apk/debug/demo-debug.apk
adb install -r demo/build/outputs/apk/androidTest/debug/demo-debug-androidTest.apk
```

在模拟器准备 `Documents/AgentBoundary`，放入 `inside.txt`（内容为 `Android boundary fixture` 加换行）、`limit.txt`（16,000 个 ASCII 字节）和 `oversized.txt`（16,001 个 ASCII 字节）。可通过 `adb push` 写入样例。打开 App 选择这个目录并授予读写权限，然后运行：

```bash
adb shell am instrument -w -r \
  -e tree 'content://com.android.externalstorage.documents/tree/primary%3ADocuments%2FAgentBoundary' \
  dev.openagentkit.collaboration.demo.test/dev.openagentkit.collaboration.demo.FileBoundaryInstrumentation
```

用 `INSTRUMENTATION_CODE: -1` 确认整轮通过。用例覆盖目录内读取、UTF-8 字节边界、绝对路径和父目录路径、只读授权下拒写、目录授权撤销后拒绝列目录与读写。再次运行前在系统选择器重新授权测试目录。
