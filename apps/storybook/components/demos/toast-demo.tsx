"use client";

import { NotificationViewport, useNotifications } from "@openagentpack/kit-chat-ui";

const TOAST_BUTTON =
	"inline-flex min-h-9 items-center rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] px-3 py-1.5 text-[length:var(--kit-text-label)] text-[var(--kit-fg)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none hover:bg-[var(--kit-bg-subtle)]";

/** 错误通知卡：useNotifications 持有时序（5 秒自动到期），push 放在接口报错处理里；右上角固定，可多条堆叠。 */
export function ToastDemo() {
	const { notifications, push, dismiss } = useNotifications();
	return (
		<div className="flex w-full max-w-lg flex-col gap-3 p-6">
			<div className="flex flex-wrap gap-2">
				<button
					type="button"
					className={TOAST_BUTTON}
					onClick={() => push({ title: "下载失败，请稍后重试", description: "文件不存在或已过期，无法下载" })}
				>
					下载失败（带详情）
				</button>
				<button type="button" className={TOAST_BUTTON} onClick={() => push({ title: "消息发送失败，请稍后重试" })}>
					发送失败（仅标题）
				</button>
			</div>
			<p role="status" className="text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
				当前 {notifications.length} 条通知；5 秒自动消失，也可点卡片右上角关闭。
			</p>
			<NotificationViewport notifications={notifications} onDismiss={dismiss} />
		</div>
	);
}

export const TOAST_CODE = `import { NotificationViewport, useNotifications } from "@openagentpack/kit-chat-ui";
import { KitError } from "@openagentkit/sdk/protocol";

export function SendErrorFeedback({ error }: { error: unknown }) {
  const { notifications, push, dismiss } = useNotifications();
  // 标题用固定短文案；服务端业务错误作详情，internal 不上屏。
  const detail = error instanceof KitError && error.code !== "internal" ? error.message : undefined;
  return (
    <>
      <button type="button" onClick={() => push({ title: "下载失败，请稍后重试", description: detail })}>
        重试下载
      </button>
      <NotificationViewport notifications={notifications} onDismiss={dismiss} />
    </>
  );
}`;
