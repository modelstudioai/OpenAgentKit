# Toast

用于展示操作完成后的短提示。调用方在操作成功后挂载组件，并在 `onDismiss` 中清理状态。连续操作时可用操作 ID 作为 `key`，让每条提示重新计时。

```tsx
{deletedSessionId && (
  <Toast key={deletedSessionId} message="会话已删除" onDismiss={() => setDeletedSessionId(null)} />
)}
```

`message` 由应用提供。`strings` 可覆盖通知区域的可访问名称。提示自动关闭，并通过通知区域向辅助技术播报。
