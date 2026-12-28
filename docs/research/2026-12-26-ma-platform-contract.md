# 百炼 MA 自有设备执行能力与接口草案

2026-12-26 · 公开文档核对与内部讨论稿

**现在可以由 MA 发出 Function，Kit 把任务交给指定设备。** 由百炼直接管理自托管环境、定向派单和设备租约，仍需平台确认。
当前实现见 [ADR-0040](../adr/0040-device-worker.md) 和 [Kit 设备接口](../interfaces.md#独立设备与任务)。

## 已验证的范围

- [双机同题实测与断线验收](2026-12-26-device-worker-results.md)覆盖 60 次真实领单和 7 个断点。
  两仓通过版本化 SDK 共用同一 Worker。Kit 承担队列和租约，百炼只持有 Function 待办和回填。
- **真实 MA**。独立 Agent 可预置本机 Function。按原调用回填后能在同一会话继续执行。[历史实测](2026-12-26-device-worker-results.md)记录了调用、回执与实际产物。部分工作空间拒绝通过会话更新追加 Function，见 [ADR-0039](../adr/0039-session-local-tools.md)。
- **Kit 离线回归**。真实 Nest HTTP、员工登录和独立队列配合模拟 MA，覆盖配对、跨账号隔离、审批、启动、撤销及重复结果。见[设备接口测试](../../apps/server/tests/device-http.test.ts)和[队列测试](../../packages/device-server/tests/queue.test.ts)。这组证据仅适用于 Kit。

## 已公开与待确认

| 能力 | 官方已公开 | 还需 MA 确认 |
| --- | --- | --- |
| 环境与工作队列 | [创建环境](https://help.aliyun.com/zh/model-studio/environment-create)列出的类型为 `cloud`。[事件流](https://help.aliyun.com/zh/model-studio/event-sse-stream)支持客户端回填自托管函数 | [MA API 目录](https://docs.agent.bailian.aliyun.com/zh/api/managed-agents/overview)未见原生 Work Queue。需确认 `self_hosted`、定向领取、租约和结果回查是否开放 |
| 动态声明 | [创建会话](https://help.aliyun.com/zh/model-studio/session-create)和[更新会话](https://help.aliyun.com/zh/model-studio/session-update)支持覆盖本会话配置。空数组会清空该字段 | [创建 Agent](https://help.aliyun.com/zh/model-studio/agent-create)的工具包枚举未列任意 Function。需确认独立增删、首次决策可见时点、撤销对在途请求的影响 |
| 离线等待 | [生产接入指南](https://help.aliyun.com/zh/model-studio/managed-agents-production)说明审批可挂起后回填。[查询会话](https://help.aliyun.com/zh/model-studio/session-get)示例列出审批待办 | 未查到 Function 待办的最长保留时间、多日离线续跑保证及过期回执语义。[Webhook 的应答和重试时限](https://help.aliyun.com/zh/model-studio/managed-agents-webhook)不能用作执行期限 |
| IM 与员工身份 | [钉钉 IM 渠道](https://help.aliyun.com/zh/model-studio/managed-agents-im-channel)群聊默认共享，创建时可选每人独立。[DWS OAuth](https://help.aliyun.com/zh/model-studio/managed-agents-oauth-credentials)支持按员工授权与隔离 Vault | 需确认签名事件能否关联发信人、原消息、MA 会话及员工 Vault。机器人扫码和群聊上下文隔离本身不授予设备权限 |

## 第三阶段平台接口提议

**下列路径、字段和状态均为提议，未接入百炼。** 时间采用 Unix 毫秒。每笔任务固定 `environment_id`、`worker_id`、
`session_id`、`session_thread_id`、`turn_event_id`、`request_event_id` 和 `call_id`。同一调用最多对应一个 `job_id`。

| 建议操作 | 必须验证的行为 |
| --- | --- |
| `POST /environments`，新增 `config.type=self_hosted` | 授权人绑定指定 Worker、项目、执行器和读写范围。设备凭据仅覆盖本环境与该设备，Worker 主动出站 |
| `POST /work-items/poll` | 校验 `credential_id`、`credential_epoch` 和目标 Worker。仅向指定设备发放 `job_id, attempt, lease_id, lease_expires_at, deadline_at`。开工前租约过期，重新领取须提高代次、更换租约 |
| `POST /work-items/{job_id}/{ack,start,heartbeat}` | 三者核对原设备、`attempt` 和 `lease_id`。ACK 确认已接收。start 复核审批、权限版本和原 MA 待办后返回 `start_receipt_id`。心跳续租并返回 `cancel_requested` |
| `POST /work-items/{job_id}/cancel` | 仅所属成员可取消。开工前阻止许可，开工后通知原 Worker 并等终态。已发许可后失联转 `unknown`，不自动更换设备或重跑 |
| `POST /work-items/{job_id}/result` 和 `GET /work-items/{job_id}` | 带原启动凭据、`result_id`、`result_digest` 和终态。相同结果返回原回执，冲突结果拒绝。若启动或提交响应丢失，按 `request_id` 回查。独立返回 MA 的 `output_event_id`，避免重复回填 |
| `PUT /sessions/{session_id}/worker-capabilities` | 按 `capabilities_revision` 比较并更新，仅展示授权的 Skill 摘要和脱敏 MCP 输入声明。撤销递增版本，使旧请求失效。保持云端配置、其他会话和共享 Agent 不变 |
| `POST /workers/{worker_id}/revoke` | 撤销递增凭据代次，停止领单、续租及启动。迟到结果只保留原作业核对证据，不恢复已撤销的执行或会话 |

正常进度为 `queued → claimed → acked → running → result → posting → delivered`。写任务在入队前等待审批。
`delivered` 仅代表核实 MA 回填，IM 送达另查。每次启动取 Kit 任务截止时间与 MA 返回的 `pending_expires_at` 中较早者，
并复核原待办。平台未提供期限时，不能承诺永久等待。已失效或归属不明时停止自动执行。

**渠道验收**。验签后按 `channel, corp_id, bot_id, conversation_id, sender_id, message_id` 绑定原消息并去重。
仅 `session_mode=per_user` 且发信人已核实绑定 `subject_id` 时，才可继续核对其设备权限。
`shared`、身份缺失、凭据撤销或跨租户一律不派往私人设备。分别核验设备终态、MA 回填和原会话送达。
