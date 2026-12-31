# @openagentkit/device-sdk

供独立服务端宿主和主动领单的设备进程使用。根入口不加载文件系统或 UI。Node 24.11 及以上可用。
本包仅作版本化离线交接，未对外发布。

| 公开入口 | 用途 |
| --- | --- |
| `@openagentkit/device-sdk` | 生成 `run_local_agent` 声明和安全的设备候选投影 |
| `@openagentkit/device-sdk/protocol` | 设备、租约、任务和结果的纯类型，无 Worker 运行时 |
| `@openagentkit/device-sdk/routing` | `DeviceRoutingPolicy` 类型，宿主只能缩小候选与提出执行建议 |
| `@openagentkit/device-sdk/channel` | 渠道身份、消息、传输和业务策略接口 |
| `@openagentkit/device-sdk/client` | `createDeviceClient`，供受信宿主以成员身份使用设备、会话和作业接口 |
| `@openagentkit/device-sdk/worker` | `createDeviceWorker`、`Driver` 等。必须由宿主注入具备独立权限边界的驱动 |

```ts
import { localAgentFunction, localAgentTargets } from "@openagentkit/device-sdk";
import { createDeviceWorker, type Driver } from "@openagentkit/device-sdk/worker";
```

只在受信发布流程使用 `localAgentFunction()`。使用 `localAgentTargets(allowed, hostId)`
时先由宿主验证身份及允许范围。不要把凭据、真实设备 ID 或工作路径当作目标标识。
## 设备 Worker

`worker.lastHeartbeatAt` 为当前实例最近一次收到有效心跳响应时的本机 Unix 毫秒时间。首次响应前为 `undefined`，重启后重新观测。宿主结合运行状态和心跳时效展示连接情况，该时间不代表执行器就绪或获得开工许可。

宿主向 `createDeviceWorker({ url, state, workspace, code, drivers })` 显式传入已就绪的本机驱动。
执行器 ID 格式为 `^[a-z][a-z0-9_-]{0,63}$`。SDK 只报告已注册且配对允许的执行器，
不会自动安装、登录或切换执行器。缺少驱动时在配对前失败。由业务宿主处理别名、专属词和默认执行器。

驱动接收只读作业与 `{ workspace, signal }`，负责隔离自身权限并响应取消，只返回 `{ status, text }`。
可选的同步 `acceptTarget(job, { workspace })` 只能收紧范围，开工前不得读取正文或执行命令。
通过 `await worker.run(signal)` 长轮询，退出时调用 `worker.close()`。仅本机回环可使用 HTTP。
首次通过安全输入传递单次配对码，重启时省略 `code`，保持服务来源和工作目录身份一致。

默认情况下，工作目录不能是家目录，也不能与设备状态目录互相包含。
服务账号的家目录不存在时仍可使用独立工作目录。已存在的家目录按真实路径核验，包括通过链接指向它的别名。
受信宿主可显式设置
`homeWorkspace: true`，传入本机真实家目录的规范绝对路径及同步 `acceptTarget` 回调。
仅此时允许状态目录位于工作区内。Worker 按路径和目录身份排除私有账本，逐层拒绝指向点目录或符号链接的目标与定位请求。这一限制也适用于普通项目中的 `.github/` 等目录。
省略路径的只读作业可由驱动在已授权工作区内处理。驱动仍须隔离实际文件访问，包括运行中出现的隐藏目录和本机私有数据。

写入默认关闭。成员在可写邀请中设置 `autoWrite: true` 且 Worker 也明确选择自动写入、提供 `allowWrite` 并未启用
`readOnly` 时，才在领单请求中声明 `autoWrite: true`。该声明不包含作业编号，具体作业由[受信服务端宿主](../device-server/README.md)核对。
设置 `readOnly: true` 后，服务端会收紧配对权限，恢复写入需要重新配对。

默认只能修改已有普通文件。需要新建时，受信宿主还须提供同步的 `allowCreate(job, { workspace })`。
仅当写任务没有规划或续接标记，且目标是工作区根目录下一个不存在的文件名时，才会调用它。
文件名不能以点开头，也不能含路径分隔符、冒号、控制字符或首尾空白。配对写权限、本机读写模式、`acceptTarget` 和 `allowWrite` 仍然生效。
Worker 在首次领取时把新建或编辑绑定到作业。重启或更换租约后，若原本要创建的文件已出现或要编辑的文件已消失，Worker 在 ACK 前拒绝该作业。
家目录模式下，私有账本目录被移动或替换后，Worker 会停止新建，避免占用账本原路径。Worker 在 ACK 前、申请开工前和调用驱动前复核，任一次不通过都不会调用驱动。
宿主须在 `allowWrite` 和驱动中区分创建与编辑，拒绝创建请求指向已有目标。校验回调不得产生副作用。
实际创建由驱动在原授权工作区按独占方式完成（例如 `wx`），遇到同名文件或链接时停止，禁止覆盖。

状态目录权限为 `0700`。凭据、执行账本与待交结果存放在本机
`0600` 数据库。Worker 收到 Kit Server 的开工许可才执行。已申请但许可不明、已启动且结果未知的作业不重跑。
回执丢失时只重交原结果，确认结算后清除暂存正文。配对令牌、租约及本机登录信息不能传入模型。

## 独立构建与交接

在仓库根目录执行以下命令。设备 SDK 自行构建 Worker，不依赖本机工具包。
生产包只收录公开模块、声明文件和使用说明。受限驱动示例单独构建，不随生产包交付。
消费者把 tgz 作为项目内的版本化依赖，提交相对文件引用及包管理器生成的 integrity。
升级后重新构建并验证声明、授权、执行及回执。不得直接引用另一个仓库的源文件。

```bash
pnpm --filter @openagentkit/device-sdk build
pnpm --filter @openagentkit/device-sdk typecheck
pnpm --filter @openagentkit/device-sdk test
pnpm --dir packages/device-sdk pack --pack-destination "$PWD/.scratch/device-sdk"
```
