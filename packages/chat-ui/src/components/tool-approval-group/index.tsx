import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import type { ToolApprovalDecision } from "@openagentkit/sdk/protocol";
import { useState } from "react";
import { resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import { ToolApprovalCard } from "../tool-approval-card/index.tsx";
import toolApprovalGroupStrings, { type ToolApprovalGroupStrings } from "./strings.ts";

const PAGER_BUTTON =
	"grid size-8 cursor-pointer place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] transition-colors hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)]";

/**
 * 多个待审批横向切换：一次只显示一张卡（不纵向铺平），用 ‹ 1/2 › 翻页。
 * 当前项被处理后自动跳到剩余的待审批；请求处理期间保留用户的选择。
 */
export function ToolApprovalGroup({
	approvals,
	onDecision,
	onDenyAndDraft,
	onRefresh,
	onStop,
	strings: stringsOverride,
}: {
	approvals: ChatToolApproval[];
	onDecision: (decision: ToolApprovalDecision) => Promise<void>;
	onDenyAndDraft?: (approval: ChatToolApproval) => Promise<void>;
	onRefresh: () => Promise<void>;
	onStop?: () => void;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ToolApprovalGroupStrings>;
}) {
	const strings = resolveStrings(toolApprovalGroupStrings, useKitLocale(), stringsOverride);
	const [selected, setSelected] = useState<{ key: string; submitted: boolean } | null>(null);
	const keyOf = (approval: ChatToolApproval) =>
		JSON.stringify([approval.batch_id, approval.call_id, approval.request_event_id]);
	const keys = approvals.map(keyOf);
	const select = (approval: ChatToolApproval) =>
		setSelected({ key: keyOf(approval), submitted: approval.status === "submitted" });
	const chosen = approvals.find((approval) => keyOf(approval) === selected?.key);
	const current =
		(chosen?.status === "submitted" && !selected?.submitted ? undefined : chosen) ??
		approvals.find((approval) => approval.status === "submitting") ??
		approvals.find((approval) => approval.status === "pending") ??
		approvals[0];
	if (!current) return null;
	const index = keys.indexOf(keyOf(current));
	return (
		<div className="grid min-w-0 gap-1">
			{approvals.length > 1 ? (
				<div className="flex items-center justify-end gap-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)]">
					<button
						type="button"
						aria-label={strings.previous}
						className={PAGER_BUTTON}
						disabled={index <= 0}
						onClick={() => select(approvals[index - 1]!)}
					>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							aria-hidden="true"
							className="size-4"
						>
							<path strokeLinecap="round" strokeLinejoin="round" d="m15 6-6 6 6 6" />
						</svg>
					</button>
					<span className="min-w-10 text-center font-mono tabular-nums">
						{index + 1} / {approvals.length}
					</span>
					<button
						type="button"
						aria-label={strings.next}
						className={PAGER_BUTTON}
						disabled={index >= approvals.length - 1}
						onClick={() => select(approvals[index + 1]!)}
					>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							aria-hidden="true"
							className="size-4"
						>
							<path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" />
						</svg>
					</button>
				</div>
			) : null}
			<ToolApprovalCard
				approval={current}
				onDenyAndDraft={onDenyAndDraft}
				onDecision={(decision) => {
					// 提交冲突时 SDK 会先标记为 stale 再刷新。保留当前卡，避免临时切页丢失错误提示。
					select(current);
					return onDecision(decision);
				}}
				onRefresh={onRefresh}
				onStop={onStop}
			/>
		</div>
	);
}
