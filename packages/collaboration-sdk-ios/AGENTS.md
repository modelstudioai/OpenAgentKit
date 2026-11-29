# iOS 协同 SDK

- `Sources/OpenAgentKitCollaboration` 提供无头 Swift SDK，依赖 Foundation 和 Security。宿主负责 UI、文件授权和前后台生命周期。
- `Demo/` 是系统文件工具示例。网络请求使用 Swift SDK，写入经过协同中心审批与连接代次校验，未知结果不得重跑。
- 源项目以 `project.yml` 为准。用 XcodeGen 生成 Xcode 工程，构建产物留在忽略目录。
- 修改协议、公开 API 或部署方式时，同步包级 README 及根文档。回归包含 Swift Package 测试和模拟器端到端测试。
