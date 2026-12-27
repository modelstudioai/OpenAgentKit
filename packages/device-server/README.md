# @openagentkit/device-server

Node 24.11+ 的可选单实例调度器。与 Kit Server 同进程，设备通过独立身份主动领单。只依赖公开设备 SDK 和 Zod。业务侧的触发词、用户偏好、原生执行器与消息投递由应用维护。

```ts
import { openDeviceServer, type DeviceDispatchHost } from '@openagentkit/device-server';

export function connect(directory: string, host: DeviceDispatchHost) {
  const server = openDeviceServer({ directory });
  try {
    return { dispatch: server.start(host), close: server.close };
  } catch (error) {
    void server.close();
    throw error;
  }
}
```

通常由 Kit Server 根据 `KIT_DEVICE_WORKER_DIR` 装配，无须另起进程。每个目录只允许一个调度者。启动前先停止使用同一侧库的旧版本。SQLite v1–v3 在事务中升级到 v4。升级前备份，禁止同时用不同版本读写目录。对旧任务保留回执和幂等记录，缺少原生检查点时须另起明确的新任务。

- 宿主实现 `DeviceDispatchHost`，负责成员、会话、配额、原待办与历史核验。发送前调用 `beforeSend`，回填在会话锁内复查并抢占 `reserve`。不确定时保留状态等对账。
- 调度器校验本轮候选、配对范围和审批，核对令牌、代次、租约和启动许可。只在确定未开工时重领。写入每轮重新审批。
- 目录匹配只返回已授权范围内对相对路径的存在性确认。等待超时不猜测，路径提示只留内存。
- `close()` 会终止等待、排空后台核对、关库并释放所有者锁。生产使用此工厂统一管理生命周期。独立包没有 HTTP 监听、登录或业务渠道。

先构建设备 SDK，再执行 `pnpm --filter @openagentkit/device-server build` 和 `pnpm --filter @openagentkit/device-server test`。离线交付须一起打包并固定 SDK 版本，不依赖相邻源码。详见[设备验收](../../docs/validation.md#设备-sdk-与宿主接入)。
