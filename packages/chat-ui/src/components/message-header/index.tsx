import type { ReactNode } from "react";

export interface MessageHeaderProps {
	/** 头像节点；提供时忽略 avatarUrl。 */
	avatar?: ReactNode;
	/** 头像图片地址；avatar 与 avatarUrl 都缺省时不渲染头像位。 */
	avatarUrl?: string;
	/** 名称节点；缺省不渲染。 */
	name?: ReactNode;
	/** 时间文案（由调用方格式化）；缺省不渲染。 */
	time?: ReactNode;
	className?: string;
}

/** 消息头部（模型体验稿）：24px 头像 + 名称 + 时间，单行 8px 间距；纯展示，跳转等业务行为由调用方通过 name/avatar 节点自带。 */
export function MessageHeader({ avatar, avatarUrl, name, time, className }: MessageHeaderProps) {
	const avatarNode =
		avatar ??
		(avatarUrl ? (
			<span className="flex size-6 shrink-0 items-center justify-center overflow-hidden">
				<img src={avatarUrl} alt="" className="size-6 object-contain" />
			</span>
		) : null);
	return (
		<div className={`flex min-w-0 items-center gap-2 ${className ?? ""}`}>
			{avatarNode}
			{name != null ? (
				<span className="min-w-0 truncate text-[length:var(--kit-text-base)] font-semibold leading-[var(--kit-leading-label)] text-[var(--kit-fg)]">
					{name}
				</span>
			) : null}
			{time != null ? (
				<span className="shrink-0 text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-tertiary)]">
					{time}
				</span>
			) : null}
		</div>
	);
}
