import type { KitStringTable } from "../../kit-i18n/index.ts";

export interface ExecutionGroupStrings {
	running: string;
	failed: string;
	interrupted: string;
	done: string;
	aria: string;
	thinking?: string;
	reading?: string;
	writing?: string;
	searching?: string;
	command?: string;
	processing?: string;
	answer?: string;
	confirm?: string;
	connect?: string;
	resend?: string;
	paused?: string;
	checking?: string;
	unknown?: string;
	receipt?: string;
	verify?: string;
	submitting?: string;
	submitted?: string;
	denied?: string;
	uncertain?: string;
	stale?: string;
	failureCount?: string;
	stopped?: string;
	viewProcess?: string;
	viewThinking?: string;
}

const executionGroupStrings: KitStringTable<Required<ExecutionGroupStrings>> = {
	"zh-CN": {
		running: "正在执行",
		failed: "执行出错",
		interrupted: "执行中断",
		done: "已执行",
		aria: "执行过程",
		thinking: "正在思考…",
		reading: "正在读取文件…",
		writing: "正在修改文件…",
		searching: "正在搜索…",
		command: "正在执行命令…",
		processing: "正在处理…",
		answer: "等待回答",
		confirm: "等待确认",
		connect: "等待本机授权",
		resend: "需重新发送",
		paused: "已暂停",
		checking: "等待本机响应",
		unknown: "执行结果未知，请核对",
		receipt: "回填结果待核对",
		verify: "本机状态待核对",
		submitting: "正在提交审批…",
		submitted: "已提交，等待结果",
		denied: "已拒绝，等待结果",
		uncertain: "审批结果未知，请核对",
		stale: "审批状态待核对",
		failureCount: "{{count}} 项失败",
		stopped: "已中断",
		viewProcess: "查看过程",
		viewThinking: "查看思考",
	},
	en: {
		running: "Running",
		failed: "Execution failed",
		interrupted: "Interrupted",
		done: "Executed",
		aria: "Execution details",
		thinking: "Thinking…",
		reading: "Reading files…",
		writing: "Updating files…",
		searching: "Searching…",
		command: "Running a command…",
		processing: "Working…",
		answer: "Waiting for your answer",
		confirm: "Waiting for approval",
		connect: "Waiting for local access",
		resend: "Resend required",
		paused: "Paused",
		checking: "Waiting for device",
		unknown: "Execution outcome unknown. Check the result.",
		receipt: "Check result delivery",
		verify: "Check device status",
		submitting: "Submitting decision…",
		submitted: "Submitted, awaiting result",
		denied: "Denied, awaiting result",
		uncertain: "Approval outcome unknown. Check status.",
		stale: "Check approval status",
		failureCount: "Failed: {{count}}",
		stopped: "Interrupted",
		viewProcess: "View activity",
		viewThinking: "View thinking",
	},
};

export default executionGroupStrings;
export { executionGroupStrings };
