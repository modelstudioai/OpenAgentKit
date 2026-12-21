import {
	Sender,
	SenderScaleContext,
	SenderScaledChangeContext,
	useSenderScaleRequest,
} from "@openagentpack/kit-chat-ui";
import { type ReactNode, useState } from "react";

// 自定义输入 dock：宿主读取缩放态请求做附加门控（如附件面板展开时不收缩），
// 经回传上下文拿最终收缩状态，驱动 dock 列宽与回底按钮行和胶囊同步收放。
export function GatedDockSender({ attachmentsOpen }: { attachmentsOpen: boolean }) {
	const [dockScaled, setDockScaled] = useState(false);
	const scaleRequest = useSenderScaleRequest();
	const gated = attachmentsOpen ? false : scaleRequest;

	return (
		<SenderScaledChangeContext.Provider value={setDockScaled}>
			<SenderScaleContext.Provider value={gated}>
				<div
					className={
						dockScaled ? "mx-auto max-w-[var(--kit-sender-compact-width)]" : "mx-auto max-w-[var(--kit-chat-width)]"
					}
				>
					<Sender variant="workspace" scaleOnBlur={gated} />
				</div>
			</SenderScaleContext.Provider>
		</SenderScaledChangeContext.Provider>
	);
}

// React 19.2 起 Context 自身即可作 Provider，等价 <SenderScaleContext.Provider value>。
export function CompactGate({ value, children }: { value: boolean; children: ReactNode }) {
	return <SenderScaleContext value={value}>{children}</SenderScaleContext>;
}

// 回传上下文同样可直接作 Provider，等价 <SenderScaledChangeContext.Provider value>。
export function ReportGate({ report, children }: { report: (scaled: boolean) => void; children: ReactNode }) {
	return <SenderScaledChangeContext value={report}>{children}</SenderScaledChangeContext>;
}

// render-prop 消费端等价 useContext(SenderScaleContext)，保留给旧代码。
export function ScaleBadge({ children }: { children: ReactNode }) {
	return (
		<SenderScaleContext.Consumer>
			{(scaled) => (
				<span hidden={!scaled}>
					输入栏已收起
					{children}
				</span>
			)}
		</SenderScaleContext.Consumer>
	);
}

// 回传上下文的 render-prop 消费端：演示如何拿到上报函数（等价 useContext）。
export function ScaleReset({ children }: { children: ReactNode }) {
	return (
		<SenderScaledChangeContext.Consumer>
			{(reportScaled) => (
				<span>
					{children}
					<button type="button" onClick={() => reportScaled(false)}>
						收起输入栏
					</button>
				</span>
			)}
		</SenderScaledChangeContext.Consumer>
	);
}
