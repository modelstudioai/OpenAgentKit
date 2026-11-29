# 协同中心包

## 职责与入口

- `src/index.ts` 暴露 headless 服务工厂与 HTTP 路由，`src/bin.ts` 提供独立 Node.js 启动入口。
- `src/runtime.ts` 管理设备 WebSocket，`src/coordinator.ts` 管理 Session 租约和命令提交，`src/managed-agents-api.ts` 和 `src/openai-agents-api.ts` 分别适配百炼 Managed Agents API 和 Agents API，`src/tool-bridge.ts` 路由端侧工具调用，`src/store.ts` 管理 PostgreSQL。
- 公开合同见[接口](../../docs/interfaces.md#协同中心独立接口)和[协议](../../docs/protocol.md#协同中心运行时协议)。

## 不变量

- 只通过 SDK 的公开入口复用 SSE 分帧。协同中心与 Kit Server 库表分离，百炼保持会话历史权威。
- PostgreSQL 只存协同元数据、摘要和设备权限。消息正文、工具实参和工具输出不入库；日志不含令牌和上游请求正文。
- 配对与设备权限按组校验。工具回执绑定设备和调用 ID，结果未知的设备操作不自动重复执行。
- 官方或第三方 UI 使用同一套版本化管理 API。后端无 UI 依赖。

## 修改与验收

- 修改路由、WS 帧或部署方式时，同步接口、协议或包 README。
- 先构建 SDK 依赖，再用包级 `typecheck` 和 `build` 检查变更。
- 用独立 PostgreSQL 测试库设置 `COLLAB_TEST_DATABASE_URL` 后运行包级 `test`。集群测试通过两个真实 HTTP/WS 监听端口访问模拟 Managed Agents API。Agents API 适配器测试核对首条输入、分页、function 回填和 SSE。
