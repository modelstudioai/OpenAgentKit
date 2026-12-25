import type { KitStringTable } from "../../kit-i18n/index.ts";

export interface ExecutionGroupStrings {
	running: string;
	failed: string;
	interrupted: string;
	done: string;
	aria: string;
}

const executionGroupStrings: KitStringTable<ExecutionGroupStrings> = {
	"zh-CN": { running: "正在执行", failed: "执行出错", interrupted: "执行中断", done: "已执行", aria: "执行过程" },
	en: {
		running: "Running",
		failed: "Execution failed",
		interrupted: "Interrupted",
		done: "Executed",
		aria: "Execution details",
	},
};

export default executionGroupStrings;
export { executionGroupStrings };
