# 设备调度包

本包仅依赖设备 SDK 的公开声明、类型与 Zod，不引用 Kit Server、数据 SDK、Provider、接力产品或 Worker 运行时。
`server.ts` 持有目录锁，`queue.ts` 维护事务状态，`dispatch.ts` 经 `DeviceDispatchHost` 复核会话、身份与回执。
所有授权从受信宿主和原配对取交集，路由策略只能缩小。已开工结果不明不得重派，处于 posting 只查回执。
迁移须从各旧库版本测试，保留未知结果与去重证据。目录提示、原始事件和凭据不进队列。
先构建设备 SDK，再执行本包 build、typecheck、test 和 Kit Server 的设备回归。验证无包关闭启动与开启缺包失败。
