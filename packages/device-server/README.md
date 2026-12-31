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
- 调度器校验本轮候选、配对范围和审批，核对令牌、代次、租约和启动许可。只在确定未开工时重领。写入每轮独立审批，默认等待成员决定。
- 允许自动写入时，邀请必须同时设置 `write: true` 和 `autoWrite: true`。仅在配对和本次领取都明确允许的情况下，
  调度器才调用可选的 `DeviceDispatchHost.approveNextWrite(owner, deviceId, signal)`。宿主先核对本人的请求和原作业预览，
  返回同步复核函数或 `undefined`。复核函数在每次尝试领取前返回仍然有效的唯一作业 ID，无法确认则返回 `undefined`。
  空轮询期间新写任务到达或原复核失效时可重新请求预览。预览须响应断线信号，不能自行批准，迟到的返回值会被丢弃。
  只有实际领取该作业时才在同一事务批准。开工前租约过期会撤回自动批准，成员手动批准保留。未接入此策略的宿主继续手动审批。
- 设备降为只读会撤回未开工的写任务。支持会话互斥的宿主实现 `interruptPending(turn, beforeInterrupt, original?)`，
  在写锁内调用一次 `await beforeInterrupt()`。仅成功时才中断原 MA 待办。若写调用尚未入队，`original` 为空。
  旧宿主只在已登记作业且原调用核对成功时收到 `interrupt`。已开工任务继续按原租约对账。
- 受信宿主可调用同步方法 `dispatch.rename(owner, deviceId, expectedName, name)`。设备自助改名时，身份取自
  `dispatchDeviceExchange` 核验的设备，宿主另行确认应用授权。新名称不符合 `DeviceNameSchema` 时返回 `invalid`。
  本人有效设备的当前名称已等于新名称时，重复请求仍返回 `renamed`。设备不存在、已撤权、成员不符或原名不匹配时返回 `stale`。
  同一成员的其他有效设备占用名称（按 NFKC 规范化后转小写比较）时返回 `duplicate`。成功返回 `renamed`，原配对、权限与任务绑定保持不变。
  内置 `DeviceQueue` 支持改名。自定义 `DeviceStore` 可以省略 `rename`，原有功能照常使用。此时调用 `dispatch.rename`
  会同步抛出 `DeviceError`，错误码为 `not_found`，表示当前存储不支持改名。
- 目录匹配只返回已授权范围内对相对路径的存在性确认。等待超时不猜测，路径提示只留内存。
- `close()` 会终止等待、排空后台核对、关库并释放所有者锁。生产使用此工厂统一管理生命周期。独立包没有 HTTP 监听、登录或业务渠道。

先构建设备 SDK，再执行 `pnpm --filter @openagentkit/device-server build` 和 `pnpm --filter @openagentkit/device-server test`。离线交付须一起打包并固定 SDK 版本，不依赖相邻源码。详见[设备验收](../../docs/validation.md#设备-sdk-与宿主接入)。
