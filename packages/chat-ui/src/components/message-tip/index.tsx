import type { CSSProperties } from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { CircleCheckIcon, CircleXIcon, XIcon } from "../icons/index.tsx";
import { useKitPortalContainer } from "../kit-portal/index.tsx";
import { type MessageInput, type MessageItem, type MessageType, messageStore } from "./store.ts";

/** 轻提示卡片（Solution 240-23451 / 240-23452 Alert）：20px 图标 + 单行文案 + 可选内联内容/操作区。
 * dist/index.css 是预构建产物（本仓不重跑 Tailwind），设计稿里的任意值用内联样式落地。 */
const CARD_STYLE: CSSProperties = {
	display: "flex",
	alignItems: "center",
	alignSelf: "center",
	maxWidth: "100%",
	pointerEvents: "auto",
	gap: 12,
	padding: "11px 12px",
	border: "1px solid var(--kit-border-subtle)",
	borderRadius: "var(--kit-radius-control)",
	background: "var(--kit-surface)",
	boxShadow: "0 2px 20px -4px rgb(0 0 0 / 10%)",
	backdropFilter: "blur(20px)",
	animation: "var(--kit-animate-overlay-in)",
};

/** 堆叠容器：顶部水平居中、向下堆叠、不拦截点击。内联样式以便自动挂载到 body 时同样生效。 */
const STACK_STYLE: CSSProperties = {
	position: "fixed",
	top: 24,
	left: "50%",
	transform: "translateX(-50%)",
	zIndex: 9999,
	display: "flex",
	flexDirection: "column",
	alignItems: "center",
	gap: 8,
	pointerEvents: "none",
};

const TITLE_STYLE: CSSProperties = {
	fontSize: "var(--kit-text-base)",
	lineHeight: "22px",
	color: "var(--kit-fg)",
	opacity: 0.8,
	whiteSpace: "nowrap",
};

const DESCRIPTION_STYLE: CSSProperties = {
	marginTop: 2,
	fontSize: "var(--kit-text-caption)",
	lineHeight: "20px",
	color: "var(--kit-fg-muted)",
	overflowWrap: "anywhere",
};

function MessageIcon({ type }: { type: MessageType }) {
	if (type === "success") {
		// 成功勾用包内 CircleCheckIcon（20 viewBox / 1.375 描边，与设计稿一致）
		return <CircleCheckIcon size={20} color="var(--kit-success)" style={{ flexShrink: 0 }} />;
	}
	// 失败叉用包内 CircleXIcon（Solution 673-34481 playstation-x，20 viewBox / 1.375 描边）
	return <CircleXIcon size={20} color="var(--kit-danger)" style={{ flexShrink: 0 }} />;
}

function MessageCard({ item }: { item: MessageItem }) {
	return (
		<div role="status" style={CARD_STYLE}>
			<MessageIcon type={item.type} />
			<div style={{ minWidth: 0 }}>
				<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
					<span style={TITLE_STYLE}>{item.title}</span>
					{item.children}
				</div>
				{item.description ? <div style={DESCRIPTION_STYLE}>{item.description}</div> : null}
			</div>
			{item.actions ? <div style={{ display: "flex", alignItems: "center", gap: 8 }}>{item.actions}</div> : null}
			{item.closable ? (
				<button
					type="button"
					aria-label="关闭提示"
					onClick={() => message.dismiss(item.id)}
					style={{
						display: "grid",
						placeItems: "center",
						width: 14,
						height: 14,
						flexShrink: 0,
						padding: 0,
						border: 0,
						background: "transparent",
						color: "var(--kit-fg-muted)",
						cursor: "pointer",
					}}
				>
					<XIcon size={14} />
				</button>
			) : null}
		</div>
	);
}

function MessageStack() {
	const items = useSyncExternalStore(messageStore.subscribe, messageStore.getSnapshot, messageStore.getSnapshot);
	const portalContainer = useKitPortalContainer();
	if (!items.length) return null;
	return createPortal(
		<div aria-live="polite" style={STACK_STYLE}>
			{items.map((item) => (
				<MessageCard key={item.id} item={item} />
			))}
		</div>,
		portalContainer ?? document.body,
	);
}

// 渲染出口状态：应用显式挂载 <MessageViewport> 时由它渲染；没挂载则在首次调用 message.* 时
// 自动创建一个 body 上的 React root（出口唯一，避免两条路径重复渲染）。
let viewportMounted = false;
let autoMounted = false;

function ensureMounted() {
	if (typeof document === "undefined" || viewportMounted || autoMounted) return;
	autoMounted = true;
	const host = document.createElement("div");
	host.setAttribute("data-kit-message-root", "");
	document.body.appendChild(host);
	createRoot(host).render(<MessageStack />);
}

/** 轻提示出口（可选）：应用里挂载一次即可；不挂载时 message.* 首次调用会自动挂载。 */
export function MessageViewport() {
	const [active] = useState(() => {
		if (autoMounted) return false;
		viewportMounted = true;
		return true;
	});
	useEffect(
		() => () => {
			if (active) viewportMounted = false;
		},
		[active],
	);
	return active ? <MessageStack /> : null;
}

/** 直接调用：message.success({ title })、message.error({ title })，无需提前挂载。 */
export const message = {
	success: (input: MessageInput) => {
		ensureMounted();
		return messageStore.push("success", input);
	},
	error: (input: MessageInput) => {
		ensureMounted();
		return messageStore.push("error", input);
	},
	dismiss: (id: string) => messageStore.dismiss(id),
};

export type { MessageInput, MessageItem, MessageType } from "./store.ts";
