# 设备 SDK

独立的宿主接入包。根入口声明工具和候选，路由与渠道入口提供无业务实现的合同。成员端客户端与 Worker 的设备凭据分开。
Worker 的协议、私有账本和执行循环归 `src/device/`，通过 `src/worker.ts` 单独打包，禁止反向依赖本机工具包。
不包含账号、设备别名、触发词、提示词策略、聊天客户端或特定 Agent 的启动命令。
依赖检查 `device-worker-only-in-node-host` 禁止产品页面、服务端及数据 SDK 加载设备端执行循环。

运行时仅依赖 Node 内建模块，执行器 ID 按 `src/agent.ts` 校验，实际授权还要核对配对范围和宿主显式注册。
变更时在仓库根运行 `pnpm --filter @openagentkit/device-sdk build`，再运行包测试和消费方回归。
特定驱动留在 `examples/`，单独用 `pnpm --filter @openagentkit/device-sdk build:example` 验证。示例不得进入 SDK 产物。
交接离线包时更新版本、依赖锁及完整性校验。不要从个人工作区绝对路径安装或对外发布。
