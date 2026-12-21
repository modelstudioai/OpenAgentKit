# message 轻提示

设计稿 Solution 240-23451 / 240-23452（Alert / Type=Success）的轻量提示卡：20px 状态图标
（成功绿勾 / 失败红叉）+ 单行 14px 文案，`padding 11px 12px`、圆角 12、描边 `--kit-border-subtle`、
`0 2px 20px -4px rgb(0 0 0 / 10%)` 阴影 + 20px 背景模糊，顶部水平居中堆叠。

## 用法

直接调用即可，**不需要提前挂载**：首次调用会自动在 body 上创建一个 React root 作为出口
（`data-kit-message-root`），之后复用同一个 root。

```tsx
import { message } from "@openagentpack/kit-chat-ui";

message.success({ title: "ID 已复制！" });
message.error({ title: "复制失败", description: error.message });
```

## 插入任意组件

`MessageInput` 支持在标题右侧（`children`）和卡片右侧（`actions`）插入任意 React 节点，
对应设计稿 240-23452 的「去查看」/「撤销」按钮：

```tsx
message.success({
  title: "任务已归档",
  children: <Button size="xs">去查看</Button>,
  actions: <Button variant="solid" size="xs">撤销</Button>,
  closable: true, // 240-23452 有 Close；240-23451 没有，默认 false
});
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `title` | `ReactNode` | 主文案（必填） |
| `children` | `ReactNode` | 标题右侧内联内容 |
| `actions` | `ReactNode` | 卡片右侧操作区 |
| `description` | `ReactNode` | 次要说明（弱化小字） |
| `closable` | `boolean` | 是否显示关闭钮，默认 `false` |
| `duration` | `number` | 自动关闭毫秒数，缺省 3000，0 表示常驻 |

`message.dismiss(id)` 可手动关闭；`message.success/error` 返回 id。

> 也可以显式挂载 `<MessageViewport />`（Portal 落到 KitPortalProvider 的容器，便于纳入宿主
> 样式作用域）；两者只会有一个出口，不会重复渲染。
