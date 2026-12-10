# PromptDialog 输入弹窗

单输入确认弹窗（Radix Dialog 语义），面向重命名等改值场景：标题 + 预填全选输入 + 取消/确认。

- 挂载即聚焦并全选预填值，直接改文字后保存即可。
- 确认值去空白；空值或与预填同值视为未变更，确认不可用。
- 破坏性/不可逆确认走 ConfirmDialog（AlertDialog 语义），本组件只承载文本输入。

## Props

下表的类型与必填项以当前源码为准；`—` 表示无固定默认值。

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `title` | `string` | 是 | — | 弹窗标题 |
| `initialValue` | `string` | 否 | `""` | 预填值，挂载即全选 |
| `placeholder` | `string` | 否 | — | 输入占位文案 |
| `busy` | `boolean` | 否 | `false` | 执行中禁用确认、取消和 Escape |
| `onConfirm` | `(value: string) => void` | 是 | — | 去空白后的输入值；成功后由调用方关闭弹窗 |
| `onCancel` | `() => void` | 是 | — | 取消回调 |
| `strings` | `Partial<PromptDialogStrings>` | 否 | — | 覆盖内置文案（键见 strings.ts） |

## 导出与使用

本目录维护：PromptDialog。

包方式接入仍使用公开入口：

```tsx
import { PromptDialog } from "@openagentpack/kit-chat-ui";
```

```bash
pnpm kit:add prompt-dialog
```

源码入口为 [index.tsx](index.tsx)。copy-in 会保留目录层级并带入 registry 声明的依赖；主题接入见文档站。

组合用法见[会话操作确认](../../../../../apps/storybook/content/docs/components/chrome.mdx#会话操作确认)。全部组件回归运行 `pnpm --filter @openagentpack/kit-chat-ui test`。
