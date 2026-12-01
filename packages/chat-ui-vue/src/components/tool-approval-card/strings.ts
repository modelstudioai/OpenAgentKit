import type { KitStringTable } from "../kit-i18n/index.ts";

/** ToolApprovalCard 文案键；status 与 ChatToolApproval 状态机一一对应。 */
export interface ToolApprovalCardStrings {
	noParams: string;
	paramError: string;
	status: {
		pending: string;
		submitting: string;
		submitted: string;
		uncertain: string;
		stale: string;
	};
	deny: string;
	allow: string;
	submitting: string;
	stop: string;
	refreshing: string;
	refresh: string;
	viewParams: string;
	submitFailed: string;
	refreshFailed: string;
	aria: string;
	request: string;
	unknownTool: string;
	unknownType: string;
	notActionable: string;
	shellPermission: string;
	shellStop: string;
	shellBackground: string;
	shellScopeUnknown: string;
	shellPreviewMissing: string;
}

const toolApprovalCardStrings: KitStringTable<ToolApprovalCardStrings> = {
	"zh-CN": {
		noParams: "未提供参数",
		paramError: "参数无法显示",
		status: {
			pending: "等待审批",
			submitting: "正在提交…",
			submitted: "已提交，等待执行状态",
			uncertain: "提交结果不明，请先刷新确认",
			stale: "审批已失效或已处理",
		},
		deny: "拒绝",
		allow: "允许",
		submitting: "正在提交…",
		stop: "停止执行",
		refreshing: "正在刷新…",
		refresh: "刷新审批状态",
		viewParams: "查看参数",
		submitFailed: "审批提交失败，请刷新状态",
		refreshFailed: "刷新失败，请重试",
		aria: "工具审批 {{name}}",
		request: "Agent 请求执行工具 {{name}}",
		unknownTool: "未知工具",
		unknownType: "未知类型",
		shellPermission:
			"本次允许仅对这条命令生效。命令可读写当前选中的本机目录 {{workspace}}，并可读取运行所需的系统文件。",
		shellStop: "允许后将停止 {{workspace}} 中的这项后台任务。",
		shellBackground: "持续运行，关闭聊天后仍可访问。",
		shellScopeUnknown: "这条审批记录未提供命令可读写的目录。",
		shellPreviewMissing: "正在获取待确认的命令。若未显示，可刷新审批状态。",
		notActionable: "审批请求信息不完整或类型不受支持，仅供查看。请刷新状态或停止执行。",
	},
	en: {
		noParams: "No parameters provided",
		paramError: "Parameters could not be displayed",
		status: {
			pending: "Awaiting approval",
			submitting: "Submitting…",
			submitted: "Submitted, awaiting execution status",
			uncertain: "Submission result unknown; refresh to confirm",
			stale: "Approval expired or already handled",
		},
		deny: "Deny",
		allow: "Allow",
		submitting: "Submitting…",
		stop: "Stop execution",
		refreshing: "Refreshing…",
		refresh: "Refresh approval status",
		viewParams: "View parameters",
		submitFailed: "Approval submission failed; refresh the status",
		refreshFailed: "Refresh failed; try again",
		aria: "Tool approval {{name}}",
		request: "Agent requests to run tool {{name}}",
		unknownTool: "unknown tool",
		unknownType: "unknown type",
		shellPermission:
			"Approval applies to this command only. It can read and write the selected local directory {{workspace}} and read the system files it needs to run.",
		shellStop: "Approval stops this background job in {{workspace}}.",
		shellBackground: "Runs in the background after you close the chat.",
		shellScopeUnknown: "This approval record does not specify which directory the command can read and write.",
		shellPreviewMissing: "Loading the command for review. Refresh the approval status if it does not appear.",
		notActionable:
			"The approval request is incomplete or its type is unsupported; view only. Refresh the status or stop the execution.",
	},
};

export default toolApprovalCardStrings;
export { toolApprovalCardStrings };
