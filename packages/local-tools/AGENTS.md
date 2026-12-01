# packages/local-tools — Node 本地文件工具

## 职责与入口

公开带目录授权的工具工厂、JSON Schema 和执行结果。成员身份、会话注册、回填及去重归 Kit Server。
入口及工具参数见 [本地工具 SDK](README.md)。`src/core/` 提供路径授权、文件读写、参数校验和 Worker 执行。
`src/tools/<name>/` 按工具组织参数与实现。`src/index.ts` 组装公开工厂，`src/search-worker.ts` 分发搜索任务。

## 不变量

- 公开入口只供 Node 使用，由 `local-tools-node-only-consumers` 检查。按同一份 schema 声明和校验工具参数。
- 工具依赖 `core`。`local-tools-core-isolation` 检查 `core` 与工具及入口之间的依赖方向。
- 所有路径经文件系统授权校验。写入要求显式目录授权、版本验证和原子提交。
- 错误返回稳定错误码与脱敏消息。后台 Worker 和 SDK 入口随同一个 Node 包构建。

## 修改步骤

修改参数或结果时同步本包 README。权限和回填变更同时校验 Kit 接口及协议。

## 验收

用临时目录运行 `pnpm --filter @openagentkit/local-tools test`；改动 Kit 接入时同时跑 Server 的 Agents API 用例。
