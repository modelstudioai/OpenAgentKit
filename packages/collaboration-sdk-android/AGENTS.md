# Android 协同 SDK

- `sdk/` 是可发布的无头 Kotlin Library，对接协同中心 HTTP 与 WebSocket。公开数据面、凭证及回执存储均不依赖宿主 UI。
- `demo/` 是独立验收 App，负责系统目录授权、文件工具、前台服务和原生演示界面。宿主对文件边界和服务生命周期负责。
- 结果未知的文件写入保留原调用记录。重连恢复会话和工具声明，已完成调用只补交回执。
- 修改 API、协议、访问控制或打包入口时，同步包级 README 与根目录的架构、接口、协议和验收文档。
- 使用 Gradle Wrapper 构建 APK 与 Maven ZIP。回归覆盖 Android 模拟器和仓库外安装。
