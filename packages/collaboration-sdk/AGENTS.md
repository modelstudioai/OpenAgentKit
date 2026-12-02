# 协同 SDK

## 职责与入口

- `src/browser/` 提供浏览器入口、WebMCP、搜索 Worker 和 IndexedDB 回执。`src/browser/tools/<name>/index.ts` 按工具存放执行逻辑，`src/browser/local-tools.ts` 统一登记。
- `src/node/` 提供 Node.js 入口、文件调用记录与协同注册适配器。`src/node/tools/<name>/` 各自实现工具，`src/node/tools/index.ts` 组装工厂并由公开 `/node` 入口导出。Kit Server 使用该入口直接执行，宿主自行管理身份、会话绑定、工具审批和回填。
- `src/node/core/` 提供目录授权、文件原语和 Worker 执行。`src/file-tools/` 提供两端共用的参数契约和纯文本逻辑。按同一份 schema 声明和校验工具参数。
- `src/client.ts` 管理共享连接与设备凭证。`src/connection.ts` 负责有序 WebSocket 请求，`src/sessions.ts` 恢复会话与展示状态，`src/tools.ts` 执行工具并回传结果。
- 公共接口见[接入说明](README.md)和[接口文档](../../docs/interfaces.md#协同-sdk)。

## 不变量

- 共享层只使用平台无关的 Web API。浏览器传递设备凭证，工具处理函数保留在注册端。Browser 入口与共享层只依赖浏览器安全的文件契约和 Web API。构建时将 Node 执行器与其搜索、后台 Bash Worker 同包交付，浏览器入口独立打包。
- 复用协同中心的运行时协议和上游事件。历史恢复后在原 Session 继续。重连重新登记工具，回放仅上报已保存结果。未知写入查状态后由调用方处理。
- `collaboration-browser-no-node` 与 `collaboration-browser-no-node-adapter` 约束浏览器和共享层的依赖。`collaboration-node-only-consumers` 与 `collaboration-node-public-entry` 检查 Node 入口的调用方。
- `collaboration-file-tools-isolation` 和 `collaboration-node-core-isolation` 约束执行层的依赖。路径经宿主目录授权校验，写入提交前复核版本。Browser 新建无法确认是否已提交时保留文件现状与 `partial_create` 回执。工具错误使用稳定错误码和脱敏消息。
- WebMCP 注册由应用显式选择。协同中心审批与浏览器工具提示分别生效。
- Demo 是独立的本地协议验收入口。测试数据与生产环境隔离，使用独立 PostgreSQL。常规回归使用模拟 Managed Agents；Live2D Demo 使用显式配置的真实 Agents API 与 TTS。

## 修改与验收

- 更新公开 API、恢复或工具语义时同步 README、接口和协议文档。
- 执行包级 `typecheck`、`test`。Node 工具用 `test:node-tools` 单独回归。改动服务端接入时同时跑 Kit 的 Agents API 与原生 MA 用例。
- 用独立测试库和 Chrome 验证浏览器 Demo。发布前在工作区外安装 `.tgz` 并验证 Browser、Node 及 Node 工具工厂。
