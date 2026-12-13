# apps/workstation

个人工作台是 `bl managed-agent pa` 运行包的 React 静态前端。按根规则及接口文档实现。

- 个人草稿、发布和上架请求在 `src/api.ts` 装配。通过 `web/experience` 和 `web/styles.css` 复用员工端外壳、广场、会话目录、对话和样式。
- 外观按[体验页组件与主题](../../docs/architecture.md)采用 `design/chat-area-replica` 的百炼浅色主题，个人表单消费同一套组件和设计变量。
- 登录链接仅用于交换本机所有者会话。发布与上架各自使用一次性计划、`ConfirmDialog` 和显式确认。
- 订阅、历史及发送由 SDK 管理。发布进度只读轮询，刷新后按服务端阶段继续。
- `pnpm --filter workstation typecheck` 校验类型，`pnpm --filter workstation e2e` 验收已构建运行包。
