import type { ChatToolApproval } from "@openagentkit/sdk/chat";
import { parseToolArguments, type ToolApprovalDecision } from "@openagentkit/sdk/protocol";
import { useMemo, useState } from "react";
import { ChevronRightIcon, ToolIcon } from "../icons/index.tsx";
import { format, resolveStrings, useKitLocale } from "../kit-i18n/index.ts";
import toolApprovalCardStrings, { type ToolApprovalCardStrings } from "./strings.ts";

export interface ToolApprovalCardProps {
	approval: ChatToolApproval;
	onDecision: (decision: ToolApprovalDecision) => Promise<void>;
	onRefresh: () => Promise<void>;
	onStop?: () => void;
	onDenyAndDraft?: (approval: ChatToolApproval) => Promise<void>;
	/** 覆盖内置文案（键见 strings.ts）；语言由 KitLocaleProvider 提供，缺省 zh-CN。 */
	strings?: Partial<ToolApprovalCardStrings>;
}

type Operation = "allow" | "deny" | "refresh" | "draft";

function serialize(value: unknown, strings: ToolApprovalCardStrings): string {
	try {
		return JSON.stringify(value, null, 2) ?? strings.noParams;
	} catch {
		return strings.paramError;
	}
}

/** 参数摘要：首个字符串参数的 key: value；多数场景无需展开即可判断。 */
function paramSummary(args: unknown): string | undefined {
	const truncate = (text: string) => {
		const compact = text.replace(/\s+/g, " ").trim();
		return compact.length > 40 ? `${compact.slice(0, 40)}…` : compact;
	};
	if (!args || typeof args !== "object" || Array.isArray(args))
		return typeof args === "string" && args.trim() ? truncate(args) : undefined;
	for (const [key, value] of Object.entries(args)) {
		if (typeof value === "string" && value.length > 0) return `${key}: ${truncate(value)}`;
	}
	return undefined;
}

/** 主操作只保留允许和拒绝，均为一步直提；不可恢复状态（submitting/submitted）不出任何按钮。 */
function CardActions({
	approval,
	actionable,
	operation,
	onAllow,
	onDeny,
	onDraft,
	onRefresh,
	onStop,
	strings,
}: {
	approval: ChatToolApproval;
	actionable: boolean;
	operation: Operation | null;
	onAllow: () => void;
	onDeny: () => void;
	onDraft?: () => void;
	onRefresh: () => Promise<void>;
	onStop?: () => void;
	strings: ToolApprovalCardStrings;
}) {
	const busy = operation !== null;
	if (actionable) {
		return (
			<div className="kit-approval-actions">
				<button type="button" onClick={onDeny} disabled={busy}>
					{operation === "deny" ? strings.submitting : strings.deny}
				</button>
				{onDraft && (
					<button type="button" disabled={busy} onClick={onDraft}>
						{operation === "draft" ? strings.submitting : strings.denyAndDraft}
					</button>
				)}
				<button
					type="button"
					className="kit-approval-primary"
					onClick={onAllow}
					disabled={busy || approval.write_blocked}
				>
					{operation === "allow" ? strings.submitting : strings.allow}
				</button>
			</div>
		);
	}
	if (approval.status === "submitted" || approval.status === "submitting") return null;
	return (
		<div className="kit-approval-actions">
			{approval.status === "pending" && !approval.actionable && onStop ? (
				<button type="button" onClick={onStop}>
					{strings.stop}
				</button>
			) : null}
			<button type="button" onClick={() => void onRefresh()} disabled={busy}>
				{busy ? strings.refreshing : strings.refresh}
			</button>
		</div>
	);
}

function WritePreview({ approval, strings }: { approval: ChatToolApproval; strings: ToolApprovalCardStrings }) {
	const args = parseToolArguments(approval.arguments);
	const path = typeof args?.file_path === "string" && args.file_path.trim() ? args.file_path : strings.pathUnknown;
	const target = approval.write_target;
	return (
		<div className="grid min-w-0 gap-1">
			<p className="font-medium">{strings.cloudWrite}</p>
			<code dir="ltr" className="whitespace-pre-wrap">
				{path}
			</code>
			{target && (
				<p className="text-[var(--kit-fg-muted)]">
					{strings.guard[target.location]} {target.path}
				</p>
			)}
			<pre className="max-h-[min(25dvh,12lh)] min-w-0 overflow-auto overscroll-contain rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)] p-3 font-mono text-[length:var(--kit-text-caption)] whitespace-pre-wrap [overflow-wrap:anywhere]">
				{approval.name === "write" && typeof args?.content === "string"
					? args.content
					: serialize(args ?? approval.arguments, strings)}
			</pre>
		</div>
	);
}

/** 参数摘要与「查看参数」同行：摘要占左侧，右侧切换展开完整 JSON 原文（等宽、不按 HTML 执行）。 */
function ParameterPreview({
	summary,
	parameters,
	strings,
}: {
	summary?: string;
	parameters: string;
	strings: ToolApprovalCardStrings;
}) {
	return (
		<details className="kit-collapse group min-w-0 rounded-[var(--kit-radius-sm)] bg-[var(--kit-bg-subtle)]">
			<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 select-none [&::-webkit-details-marker]:hidden">
				{summary && (
					<span className="min-w-0 flex-1 truncate font-mono text-[length:var(--kit-text-caption)] text-[var(--kit-fg)]">
						{summary}
					</span>
				)}
				<span className="flex min-w-0 items-center gap-1 text-[length:var(--kit-text-caption)] text-[var(--kit-fg-muted)] transition-colors group-hover:text-[var(--kit-fg)]">
					{strings.viewParams}
					{/* 折叠标记统一用 chevron-right 设计资产（自带 40% 墨色），钉在基色上不随行内 hover 变调。 */}
					<ChevronRightIcon className="size-3.5 shrink-0 text-[var(--kit-fg)] transition-transform group-open:rotate-90" />
				</span>
			</summary>
			<pre className="max-h-[min(25dvh,12lh)] sm:max-h-[min(35dvh,15lh)] overflow-auto overscroll-contain group-open:motion-safe:animate-[var(--kit-animate-expand)] border-t border-[var(--kit-border)] px-3 py-2 leading-[var(--kit-leading-caption)] whitespace-pre-wrap font-mono text-[length:var(--kit-text-caption)] [overflow-wrap:anywhere]">
				{parameters}
			</pre>
		</details>
	);
}

/**
 * HITL 审批卡：冻结参数卡上完整可查，允许与拒绝都是一步直提，不弹确认窗；
 * 提交后由服务端按 Provider 最新状态再次校验。只展示调用方提供的审批状态，不自动重发；
 * 结果不明或过期时用安静的恢复入口刷新。
 */
export function ToolApprovalCard(props: ToolApprovalCardProps) {
	const { batch_id, call_id, request_event_id } = props.approval;
	// 批次内切换、重连后替换同名请求时，旧卡的参数展开态和异步结果不能继承。
	return <ApprovalRequest key={JSON.stringify([batch_id, call_id, request_event_id])} {...props} />;
}

function ApprovalHeader({
	approval,
	name,
	showStatus,
	strings,
}: {
	approval: ChatToolApproval;
	name: string;
	showStatus: boolean;
	strings: ToolApprovalCardStrings;
}) {
	const pending = approval.status === "pending";
	const source = [
		approval.server_label?.trim(),
		approval.session_thread_id !== "thrd_main" && approval.session_thread_id,
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<div className="flex min-w-0 items-start gap-2">
			<ToolIcon size={16} className="mt-1 shrink-0 text-[var(--kit-warning-fg)]" />
			<div className="min-w-0 flex-1">
				<p className="font-semibold text-[var(--kit-fg)]">{format(strings.request, { name })}</p>
				<p className="text-[length:var(--kit-text-caption)] leading-[var(--kit-leading-caption)] text-[var(--kit-fg-muted)]">
					<span>{approval.tool_type || strings.unknownType}</span>
					{source && ` · ${source}`}
				</p>
				{showStatus && (
					<span role="status" className={pending ? "sr-only" : "block text-[var(--kit-fg-muted)]"}>
						{strings.status[approval.status]}
					</span>
				)}
			</div>
		</div>
	);
}

function ApprovalRequest({
	approval,
	onDecision,
	onRefresh,
	onStop,
	onDenyAndDraft,
	strings: stringsOverride,
}: ToolApprovalCardProps) {
	const strings = resolveStrings(toolApprovalCardStrings, useKitLocale(), stringsOverride);
	const [operation, setOperation] = useState<Operation | null>(null);
	const [error, setError] = useState<"submitFailed" | "refreshFailed" | null>(null);
	const parameters = useMemo(() => serialize(approval.arguments, strings), [approval.arguments, strings]);
	const pending = approval.status === "pending";
	const actionable = approval.actionable && pending && error === null;
	const name = approval.name || strings.unknownTool;
	const summary = paramSummary(approval.arguments);
	const cloudWrite = approval.tool_type === "builtin" && ["write", "edit"].includes(approval.name);
	const decide = async (result: "allow" | "deny" | "draft") => {
		if (operation || !actionable || (result === "allow" && approval.write_blocked)) return;
		setOperation(result);
		setError(null);
		try {
			if (result === "draft") await onDenyAndDraft?.(approval);
			else await onDecision({ batch_id: approval.batch_id, call_id: approval.call_id, result });
		} catch {
			setError("submitFailed");
		} finally {
			setOperation(null);
		}
	};
	const refresh = async () => {
		if (operation) return;
		setOperation("refresh");
		try {
			await onRefresh();
			setError(null);
		} catch {
			setError("refreshFailed");
		} finally {
			setOperation(null);
		}
	};
	return (
		<section
			aria-label={format(strings.aria, { name })}
			className="grid min-w-0 gap-3 rounded-[var(--kit-radius-composer)] border border-[var(--kit-border)] bg-[var(--kit-surface)] p-3 text-[length:var(--kit-text-label)] leading-[var(--kit-leading-label)] [overflow-wrap:anywhere] motion-safe:animate-[var(--kit-animate-in)] sm:p-4"
		>
			<ApprovalHeader
				approval={approval}
				name={name}
				showStatus={!pending || (actionable && !operation)}
				strings={strings}
			/>
			{approval.write_blocked && (
				<p role="alert" className="text-[var(--kit-danger)]">
					{strings[approval.write_block_reason ?? "blocked"]}
				</p>
			)}
			{cloudWrite && <WritePreview approval={approval} strings={strings} />}
			<ParameterPreview summary={cloudWrite ? undefined : summary} parameters={parameters} strings={strings} />
			{pending && !approval.actionable ? (
				<p className="text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)]">{strings.notActionable}</p>
			) : null}
			<CardActions
				approval={approval}
				actionable={actionable}
				operation={operation}
				onAllow={() => void decide("allow")}
				onDeny={() => void decide("deny")}
				onDraft={cloudWrite && !approval.write_block_reason && onDenyAndDraft ? () => void decide("draft") : undefined}
				onRefresh={refresh}
				onStop={onStop}
				strings={strings}
			/>
			{error && ["pending", "uncertain", "stale"].includes(approval.status) ? (
				<p role="alert" className="text-[length:var(--kit-text-label)] text-[var(--kit-danger)]">
					{strings[error]}
				</p>
			) : null}
		</section>
	);
}
