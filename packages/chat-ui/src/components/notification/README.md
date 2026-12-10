# Notification 通知卡

右上角错误通知（对齐 bailian-web notification 语义）：接口报错不再用页面横幅展示，
改为浮层通知卡，5 秒自动消失、可手动关闭，多条竖向堆叠。**轻量成功/失败提示走 message**，
不要用这里。

- `useNotifications` 持有时序（追加、自动到期、订阅），`push` 放在调用方的错误处理里。
- `<NotificationViewport>` 受控渲染 `notifications`，Portal 落点跟随 KitPortalProvider（未包裹时落 body）。
- 组件不发起请求、不感知错误码；文案与展示时机由调用方决定。

## Props

### NotificationViewport

| 参数 | 类型 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `notifications` | `NotificationItem[]` | 是 | — | 当前通知列表（受控） |
| `onDismiss` | `(id: string) => void` | 是 | — | 关闭回调，通常传 `useNotifications().dismiss` |
| `strings` | `Partial<NotificationStrings>` | 否 | — | 覆盖内置文案（键见 strings.ts） |

### useNotifications

| 返回值 | 类型 | 说明 |
| --- | --- | --- |
| `notifications` | `NotificationItem[]` | 当前通知（`useSyncExternalStore` 订阅） |
| `push` | `(input: NotificationInput) => string` | 追加通知并返回 id；`duration` 缺省 5000，0 表示常驻 |
| `dismiss` | `(id: string) => void` | 立即移除；自动到期与手动关闭共用 |

```tsx
import { NotificationViewport, useNotifications } from "@openagentpack/kit-chat-ui";

const { notifications, push, dismiss } = useNotifications();
push({ title: "消息发送失败", description: error.message });
<NotificationViewport notifications={notifications} onDismiss={dismiss} />;
```
