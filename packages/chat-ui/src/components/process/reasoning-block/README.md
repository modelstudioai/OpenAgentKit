# ReasoningBlock 思考过程

显示状态标题和可展开的 Markdown 正文。流式思考或已有正文时默认展开，所属执行组可以独立收起。默认开合条件相同时，保留用户的手动选择。

- `text` 是累计文本，展开后渲染为 Markdown。
- `status` 支持 streaming / done / failed / interrupted，`contentMaxHeight` 控制正文高度。
- 思考中图标为 bfal 稿同款 APNG 动图（`thinking-active-src.ts` 内联 data URI 随包分发），加载失败或 `prefers-reduced-motion` 时回落静态旋转环。
- 展开内容超出限高时上下各留 48px 渐隐（mask，取卡片自底色，暗色主题自适应）：只在对应方向还有未展示内容时出现，滚到顶不显示顶部、滚到底不显示底部；不溢出时不出现。

## Props

下表的类型与必填项以当前源码为准；`—` 表示无固定默认值。

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `text` | `string` | 是 | — | 必填，思考原文；摘要行取首个非空行 |
| `status` | `"streaming" \| "done" \| "failed" \| "interrupted"` | 否 | — | 思考状态；缺省不标记完成 |
| `className` | `string` | 否 | — | 追加到根 `details` 的工具类 |
| `contentMaxHeight` | `string` | 否 | `"max-h-80"` | 展开内容限高工具类，整体替换默认值；`max-h-none` 取消限高 |

## 导出与使用

本目录维护：ReasoningBlock。

包方式接入仍使用公开入口：

```tsx
import { ReasoningBlock } from "@openagentpack/kit-chat-ui";
```

```bash
pnpm kit:add reasoning-block
```

源码入口为 [index.tsx](index.tsx)。copy-in 会保留目录层级并带入 registry 声明的依赖；主题接入见文档站。

组件依赖：[process-step](../step/README.md)。

完整用法与参数见[文档站对应页面](../../../../../../apps/storybook/content/docs/components/feedback/reasoning-block.mdx)。全部组件回归运行 `pnpm --filter @openagentpack/kit-chat-ui test`。
