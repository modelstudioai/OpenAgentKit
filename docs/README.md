# 文档

本目录是贡献者与维护者的工程文档；面向使用者的快速开始、概念、SDK、组件与 API 文档在
[`apps/storybook/content/docs`](../apps/storybook/content/docs)。

## 阅读顺序

1. [`architecture.md`](./architecture.md)：进程、分层、依赖方向与数据流。
2. [`configuration.md`](./configuration.md)：仓库根 `.env.development` 与 `.env.production` 的读取规则和变量。
3. [`repository-layout.md`](./repository-layout.md)：源码与测试放置规则。
4. [`interfaces.md`](./interfaces.md)：跨层接口与后端 op 对照表。
5. [`protocol.md`](./protocol.md)：SSE 帧、重连、去重、错误模型与确认令牌。
6. [`validation.md`](./validation.md)：测试分层、门禁与真实 Cloud 规则。
7. [`adr/`](./adr/)：已接受的架构决策与背景。
8. [`research/`](./research/)：Provider/SDK 公开合同与上游 API 证据，含[本机工具选择的真实 MA 基线与四组对照](./research/2026-12-25-local-tool-routing.md)。

开发工作流 Skill：[`skills/react-to-vue/SKILL.md`](./skills/react-to-vue/SKILL.md)，
用于按 L2 等价标准把 React 组件或页面移植到 Vue 3（贡献者工具，不是
`scripts/skills` 生成的产品 Skill）。

## 后台设备与 MA 接力

[后台设备领单](./device-workers.md)介绍独立成员客户端、Worker 和服务端宿主接入。[设备 SDK](../packages/device-sdk/README.md)说明六个公开入口与锁版本交接。[构建与验收](./validation.md#设备-sdk-与宿主接入)区分生产 SDK 和[只读示例](../packages/device-sdk/examples/README.md)。

另见[远程 MA 委派实验](./research/2026-12-25-device-routing.md)及[Claude 和 OpenAI 接力参考](./research/2026-12-26-managed-agent-relay-references.md)。

## 维护约定

- 新增后端操作同步 `interfaces.md` 的 op 对照表；改协议同步 `protocol.md`；改分层同步
  `architecture.md` 与 `.dependency-cruiser.cjs`。
- 长期上游证据放 `research/`；难以撤销的决策写成 `adr/NNNN-*.md`。
- 验收证据放 PR 描述或 CI artifact，不提交逐次验收记录。
- `pnpm check:docs` 校验文档中的命令真实存在、每个包都有 `AGENTS.md`。
