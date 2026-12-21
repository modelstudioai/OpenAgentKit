import { createPortal } from "react-dom";
import { XIcon } from "../icons/index.tsx";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { useKitPortalContainer } from "../kit-portal/index.tsx";
import type { NotificationItem } from "./store.ts";
import notificationStrings, { type NotificationStrings } from "./strings.ts";

/** 右上角错误通知堆叠（对齐 bailian-web notification 语义）：受控渲染调用方持有的
 * notifications，时序（自动到期）由 useNotifications 管理；Portal 落点跟随 KitPortalProvider。
 * 轻量提示（成功/失败）走 message，不要用这里。 */
export function NotificationViewport({
	notifications,
	onDismiss,
	strings: stringsOverride,
}: {
	notifications: NotificationItem[];
	onDismiss: (id: string) => void;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<NotificationStrings>;
}) {
	const strings = resolveStrings(notificationStrings, useKitLocale(), stringsOverride);
	const portalContainer = useKitPortalContainer();
	if (!notifications.length) return null;
	return createPortal(
		// 弹层容器不拦截点击，卡片自身恢复 pointer-events；fixed 定位不受 contents 祖先影响。
		<div
			aria-live="assertive"
			className="pointer-events-none fixed top-6 right-6 z-[9999] flex w-[360px] max-w-[calc(100vw-3rem)] flex-col gap-4"
		>
			{notifications.map((notification) => (
				<div
					key={notification.id}
					role="alert"
					className={`pointer-events-auto flex gap-4 rounded-[var(--kit-radius-panel)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)] px-6 py-5 shadow-[var(--kit-shadow-notification)] [animation:var(--kit-animate-overlay-in)] ${
						notification.description ? "items-start" : "items-center"
					}`}
				>
					{/* 圆圈 X（bailian-web BfalPlaystationX 24/1.65），与标题等高顶对齐。 */}
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth={1.65}
						strokeLinecap="round"
						strokeLinejoin="round"
						className="size-6 shrink-0 text-[var(--kit-danger)]"
					>
						<path d="m8.5 8.5 7 7m-7 0 7-7M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18" />
					</svg>
					<div className="min-w-0 flex-1">
						<p className="text-[length:var(--kit-text-heading)] leading-[1.5] text-[var(--kit-fg)]">
							{notification.title}
						</p>
						{notification.description ? (
							<p className="mt-2 text-[length:var(--kit-text-base)] leading-[1.571] text-[var(--kit-fg)] [overflow-wrap:anywhere]">
								{notification.description}
							</p>
						) : null}
					</div>
					<button
						type="button"
						aria-label={strings.close}
						onClick={() => onDismiss(notification.id)}
						className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-[var(--kit-radius-xs)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]"
					>
						<XIcon size={16} />
					</button>
				</div>
			))}
		</div>,
		portalContainer ?? document.body,
	);
}
