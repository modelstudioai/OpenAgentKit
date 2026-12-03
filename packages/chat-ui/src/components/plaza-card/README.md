# PlazaCard 智能体卡片

展示智能体身份、分类、近 30 天调用次数与开始体验入口。

- `entry` 使用 SDK 的 PlazaEntry，`onOpen` 返回选中的 slug。
- 整卡点击即开始体验，Enter / Space 同样触发打开；卡片本身是 `role="button"` 的焦点目标，可访问名为「Agent 名，开始体验」。
- 布局：卡片内边距 8px，行高与 infra MCP 广场卡片对齐（整卡约 88px）；左图标与右侧内容列顶部对齐，内容列自上而下是名称行（含精选/我的，行高 22px）、描述（行高 20px）和底部行（类型标签 + 近 30 天调用次数，悬停展示完整口径），列内间距 4px，底部行因此与名称/描述同左边缘、调用次数贴卡片右侧。
- `variant="feature"` 为精选大卡：背景图（4 张内置图按 `coverIndex` 轮换）铺满卡片，底部白色信息面板悬浮（名称 + 两行描述 + 底部行），卡片最小高度 256px。
- 调用次数千位以上按 k 缩写（如 `1.2k`），数据取自 `entry.stats.turns_30d`；不再展示最近使用时间、能力徽标和示例问法。
- 卡片图标按 `entry.category` 取内置分类图片（通用 / 写作 / 编程 / 数据分析 / 其他）；分类映射缺失时才回退 `entry.icon` 或占位 emoji。

## Props

下表的类型与必填项以当前源码为准；`—` 表示无固定默认值。

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `entry` | `{ slug: string; display_name: string; suggested_prompts: string[]; capabilities: { streaming: boolean; fileUpload: boolean; artifacts: boolean; threads: boolean; reasoning: boolean; }; category: "other" \| "data" \| "general" \| "writing" \| "coding"; featured: boolean; stats: { mine: boolean; turns_30d: number; last_used_at?: string \| undefined; }; description?: string \| undefined; icon?: string \| undefined; opening_remarks?: string \| undefined; theme?: { accent?: string \| undefined; iconBackground?: string \| undefined; } \| undefined; }` | 是 | — | 必填，来自 `@openagentkit/sdk/protocol`，包括 Agent 展示信息和 stats |
| `onOpen` | `(slug: string) => void` | 是 | — | 必填，由调用方更新路由、选中 Agent 与会话状态 |
| `variant` | `"default" \| "feature"` | 否 | `"default"` | 卡片形态：`feature` 为精选大卡 |
| `coverIndex` | `number` | 否 | `0` | 精选大卡背景图序号，按 4 张图循环取模 |

## 导出与使用

本目录维护：PlazaCard；内部时间文案辅助函数 relativeUsedLabel。

包方式接入仍使用公开入口：

```tsx
import { PlazaCard } from "@openagentpack/kit-chat-ui";
```

```bash
pnpm kit:add plaza-card
```

源码入口为 [index.tsx](index.tsx)。copy-in 会保留目录层级并带入 registry 声明的依赖；主题接入见文档站。

组件依赖：[agent-header](../agent-header/README.md)。

同目录测试：[plaza.test.tsx](plaza.test.tsx)。

完整用法与参数见[智能体卡片文档](../../../../../apps/storybook/content/docs/components/plaza/plaza-card.mdx)。全部组件回归运行 `pnpm --filter @openagentpack/kit-chat-ui test`。
